/**
 * #1 sync reconnection (2026-06-15 audit): a dropped socket used to leave the
 * transport permanently "connected" with frames piling into a dead outbox.
 * These cover the WebSocketTransport backoff/reconnect machinery and the
 * CollabConnection re-handshake + status signal it drives.
 */
import { describe, it, expect, vi } from "vitest";
import { Doc } from "yjs";
import { createEncoder, toUint8Array, writeVarUint } from "lib0/encoding";
import { writeSyncStep2 } from "y-protocols/sync";
import { CollabConnection } from "./collab-connection.js";
import { DURABLE_DELIVERY_MESSAGE, decodeDurableDelivery, encodeDurableDelivery } from "./durable-delivery.js";
import type { ConnectionStatus } from "./collab-connection.js";
import { WebSocketTransport } from "./websocket-transport.js";
import type { WebSocketLike, SchedulerLike } from "./websocket-transport.js";
import type { Transport, TransportStatus } from "./transport.js";

const bytes = (...n: number[]) => new Uint8Array(n);

/** A WebSocketLike whose lifecycle events are driven by the test. */
class FakeSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  binaryType = "";
  sent: Uint8Array[] = [];
  closed = false;
  private listeners: Record<string, ((e: unknown) => void)[]> = {};
  send(d: Uint8Array): void {
    this.sent.push(d);
  }
  close(): void {
    this.closed = true;
  }
  addEventListener(type: string, l: (e: unknown) => void): void {
    (this.listeners[type] ??= []).push(l);
  }
  removeEventListener(type: string, l: (e: unknown) => void): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((x) => x !== l);
  }
  private dispatch(type: string, e?: unknown): void {
    for (const l of [...(this.listeners[type] ?? [])]) l(e);
  }
  open(): void {
    this.readyState = 1;
    this.dispatch("open");
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.dispatch("close", { code });
  }
  receive(data: Uint8Array): void {
    this.dispatch("message", { data });
  }
}

/** A scheduler the test fires by hand; records the delays requested. */
class ManualScheduler implements SchedulerLike {
  delays: number[] = [];
  private tasks: { id: number; fn: () => void }[] = [];
  private nextId = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    this.delays.push(ms);
    const id = this.nextId++;
    this.tasks.push({ id, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.tasks = this.tasks.filter((t) => t.id !== handle);
  }
  get pending(): number {
    return this.tasks.length;
  }
  runNext(): void {
    const t = this.tasks.shift();
    t?.fn();
  }
}

function makeTransport(opts?: ConstructorParameters<typeof WebSocketTransport>[1]) {
  const sockets: FakeSocket[] = [];
  const t = new WebSocketTransport(() => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  }, { random: () => 1, ...opts });
  return { t, sockets };
}

describe("WebSocketTransport reconnection", () => {
  it("pauses opted-in policy denial and keeps transient closure retryable", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({
      scheduler: sched,
      reconnect: { stopOnPolicyViolation: true },
    });
    const denied: boolean[] = [];
    t.onPolicyDenied(() => denied.push(true));
    t.connect();
    t.send(bytes(1));
    sockets[0]!.drop(1008);
    t.send(bytes(2));
    expect(denied).toEqual([true]);
    expect(sched.pending).toBe(0);

    t.retryNow();
    sockets[1]!.open();
    expect(sockets[1]!.sent).toEqual([]);
    sockets[1]!.drop(1013);
    expect(sched.pending).toBe(1);
    expect(denied).toEqual([true]);
    t.disconnect();
  });

  it("keeps policy closure reconnectable for background connections", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({ scheduler: sched });
    t.connect();
    sockets[0]!.drop(1008);
    expect(sched.pending).toBe(1);
    t.disconnect();
  });

  it("buffers sends until open, then flushes", () => {
    const { t, sockets } = makeTransport();
    t.connect();
    t.send(bytes(1));
    expect(sockets[0]!.sent).toEqual([]); // buffered (socket not open)
    sockets[0]!.open();
    expect(sockets[0]!.sent).toEqual([bytes(1)]); // flushed on open
  });

  it("reconnects with backoff after an unexpected drop and re-emits open", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({ scheduler: sched, reconnect: { baseDelayMs: 100 } });
    const statuses: TransportStatus[] = [];
    t.onStatus((s) => statuses.push(s));
    t.connect();
    sockets[0]!.open();
    expect(statuses).toEqual(["open"]);
    sockets[0]!.drop();
    expect(statuses).toEqual(["open", "closed"]);
    expect(sched.pending).toBe(1); // a reconnect is scheduled
    sched.runNext(); // fire backoff → opens a NEW socket
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(statuses).toEqual(["open", "closed", "open"]);
  });

  it("does NOT reconnect after an intentional disconnect", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({ scheduler: sched });
    t.connect();
    sockets[0]!.open();
    t.disconnect();
    expect(sockets[0]!.closed).toBe(true);
    sockets[0]!.drop(); // the real socket's close fires after our close()
    expect(sched.pending).toBe(0); // no reconnect scheduled
    expect(sockets).toHaveLength(1);
  });

  it("backs off exponentially up to the cap", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({
      scheduler: sched,
      reconnect: { baseDelayMs: 100, factor: 2, maxDelayMs: 350 },
    });
    t.connect();
    sockets[0]!.drop(); // attempt 0 → 100
    sched.runNext();
    sockets[1]!.drop(); // attempt 1 → 200
    sched.runNext();
    sockets[2]!.drop(); // attempt 2 → 400, capped to 350
    expect(sched.delays).toEqual([100, 200, 350]);
  });

  it("spreads reconnects between half and the full delay", () => {
    for (const [random, delay] of [[0, 50], [1, 100]] as const) {
      const sched = new ManualScheduler();
      const { t, sockets } = makeTransport({
        scheduler: sched,
        random: () => random,
        reconnect: { baseDelayMs: 100 },
      });
      t.connect();
      sockets[0]!.drop();
      expect(sched.delays).toEqual([delay]);
      t.disconnect();
    }
  });

  it("keeps backing off while the relay opens each socket only to refuse it", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({ scheduler: sched });
    t.connect();
    for (let i = 0; i < 5; i++) {
      sockets[i]!.open();
      sockets[i]!.drop(1013);
      sched.runNext();
    }
    expect(sched.delays).toEqual([500, 1000, 2000, 4000, 8000]);
    sockets[5]!.open();
    sockets[5]!.receive(bytes(1)); // the link works
    sockets[5]!.drop();
    expect(sched.delays.at(-1)).toBe(500);
  });

  it("starts the backoff again after a silent link that stayed open", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({ scheduler: sched, reconnect: { baseDelayMs: 100 } });
    t.connect();
    sockets[0]!.drop(); // → 100
    sched.runNext();
    sockets[1]!.open();
    now.mockReturnValue(6_000);
    sockets[1]!.drop(); // open for five seconds → 100 again
    now.mockRestore();
    expect(sched.delays).toEqual([100, 100]);
  });

  it("bounds the outbox while down (drops the oldest)", () => {
    const { t, sockets } = makeTransport({ reconnect: { maxOutboxFrames: 2 } });
    t.connect();
    t.send(bytes(1));
    t.send(bytes(2));
    t.send(bytes(3)); // cap 2 → bytes(1) dropped
    sockets[0]!.open();
    expect(sockets[0]!.sent).toEqual([bytes(2), bytes(3)]);
  });

  // L6 — "Retry now": force an immediate reconnect instead of waiting on backoff.
  it("retryNow() cancels the pending backoff and reopens immediately", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({ scheduler: sched, reconnect: { baseDelayMs: 100 } });
    const statuses: TransportStatus[] = [];
    t.onStatus((s) => statuses.push(s));
    t.connect();
    sockets[0]!.open();
    sockets[0]!.drop();
    expect(sched.pending).toBe(1); // a backoff reconnect is scheduled
    t.retryNow();
    expect(sched.pending).toBe(0); // the pending backoff timer was cancelled
    expect(sockets).toHaveLength(2); // reopened right away, not after the delay
    sockets[1]!.open();
    expect(statuses).toEqual(["open", "closed", "open"]);
  });

  it("retryNow() resets the backoff so a later drop starts from base again", () => {
    const sched = new ManualScheduler();
    const { t, sockets } = makeTransport({
      scheduler: sched,
      reconnect: { baseDelayMs: 100, factor: 2 },
    });
    t.connect();
    sockets[0]!.drop(); // attempt 0 → 100
    sched.runNext();
    sockets[1]!.drop(); // attempt 1 → 200
    expect(sched.delays).toEqual([100, 200]);
    t.retryNow(); // cancels the 200 timer, reopens, resets attempt to 0
    sockets[2]!.drop(); // attempt 0 again → 100
    expect(sched.delays).toEqual([100, 200, 100]);
  });

  it("retryNow() is a no-op while a socket is live (connecting/open)", () => {
    const { t, sockets } = makeTransport();
    t.connect();
    sockets[0]!.open();
    t.retryNow();
    expect(sockets).toHaveLength(1); // already connected → no new socket
  });

  it("retryNow() is a no-op after an intentional disconnect", () => {
    const { t, sockets } = makeTransport();
    t.connect();
    sockets[0]!.open();
    t.disconnect();
    t.retryNow();
    expect(sockets).toHaveLength(1); // we don't want a connection → stays down
  });
});

/** A transport whose status stream the test drives directly. */
class FakeTransport implements Transport {
  sent: Uint8Array[] = [];
  retries = 0;
  private statusH = new Set<(s: TransportStatus) => void>();
  send(d: Uint8Array): void {
    this.sent.push(d);
  }
  onMessage(): () => void {
    return () => {};
  }
  connect(): void {}
  disconnect(): void {}
  retryNow(): void {
    this.retries += 1;
  }
  onStatus(h: (s: TransportStatus) => void): () => void {
    this.statusH.add(h);
    return () => this.statusH.delete(h);
  }
  emit(s: TransportStatus): void {
    for (const h of [...this.statusH]) h(s);
  }
}

describe("CollabConnection reconnect handshake", () => {
  it("clears terminal denial only after the retried link completes Yjs sync", () => {
    const { t, sockets } = makeTransport({ reconnect: { stopOnPolicyViolation: true } });
    const doc = new Doc();
    const conn = new CollabConnection({ doc }, t);
    const policies: boolean[] = [];
    conn.onPolicyDenied((denied) => policies.push(denied));
    try {
      conn.connect();
      sockets[0]!.drop(1008);
      expect(policies).toEqual([true]);
      conn.retryNow();
      sockets[1]!.open();
      expect(sockets[1]!.sent.length).toBeGreaterThan(0);
      expect(policies).toEqual([true]);
      const step2 = createEncoder();
      writeVarUint(step2, 0); // sync message
      writeSyncStep2(step2, doc);
      sockets[1]!.receive(toUint8Array(step2));
      expect(policies).toEqual([true, false]);
    } finally {
      conn.destroy();
      doc.destroy();
    }
  });

  it("re-runs the sync handshake on a reconnect (not on the first open)", () => {
    const tr = new FakeTransport();
    const conn = new CollabConnection({ doc: new Doc() }, tr);
    conn.connect();
    const afterConnect = tr.sent.length; // handshake queued synchronously
    expect(afterConnect).toBeGreaterThan(0);
    tr.emit("open"); // first open: handshake already queued, no re-send
    expect(tr.sent.length).toBe(afterConnect);
    tr.emit("closed");
    tr.emit("open"); // reconnect: re-handshake
    expect(tr.sent.length).toBeGreaterThan(afterConnect);
    conn.destroy();
  });

  it("keeps the cursor and image requests of other code when presence changes or the link returns", () => {
    const tr = new FakeTransport();
    const author = { kind: "human" as const, userId: "u", name: "Ada" };
    const conn = new CollabConnection({ doc: new Doc() }, tr, { author });
    const state = () => conn.awareness.getLocalState();
    const others = { galleyBlobWants: ["hash"], cursor: { anchor: 3 } };
    conn.connect();
    tr.emit("open");
    for (const [field, value] of Object.entries(others)) conn.awareness.setLocalStateField(field, value);

    conn.setLocalFocusedThread("t");
    expect(state()).toEqual({ author, focusedThreadId: "t", ...others });
    conn.setLocalFocusedThread(null);
    expect(state()).toEqual({ author, ...others });
    conn.setLocalAuthorName("Grace");
    expect(state()).toMatchObject({ author: { name: "Grace" }, ...others });
    tr.emit("closed");
    tr.emit("open");
    expect(state()).toMatchObject({ author: { name: "Grace" }, ...others });

    conn.disconnect();
    conn.connect();
    expect(state()).not.toHaveProperty("cursor"); // a deliberate departure starts clean
    conn.destroy();
  });

  it("asks again for a save confirmation whose answer was lost in a drop", async () => {
    const { t, sockets } = makeTransport({ scheduler: { setTimeout: (fn) => fn(), clearTimeout() {} } });
    const conn = new CollabConnection({ doc: new Doc() }, t);
    const requests = (socket: FakeSocket) => socket.sent.filter((d) => d[0] === DURABLE_DELIVERY_MESSAGE);
    conn.connect();
    sockets[0]!.open();
    const confirmed = conn.confirmPersisted(1_000);
    const [request] = requests(sockets[0]!);
    sockets[0]!.drop();
    sockets[1]!.open();
    expect(requests(sockets[1]!)).toEqual([request]);
    const { token } = decodeDurableDelivery(request!);
    sockets[1]!.receive(encodeDurableDelivery({ kind: "complete", token }));
    expect(await confirmed).toBe(true);
    conn.destroy();
  });

  it("stops waiting for a save confirmation when access is denied", async () => {
    const { t, sockets } = makeTransport({ reconnect: { stopOnPolicyViolation: true } });
    const conn = new CollabConnection({ doc: new Doc() }, t);
    conn.connect();
    sockets[0]!.open();
    const waiting = conn.confirmPersisted(60_000);
    sockets[0]!.drop(1008);
    expect(await waiting).toBe(false);
    expect(await conn.confirmPersisted(60_000)).toBe(false);
    conn.destroy();
  });

  it("surfaces connected/disconnected to onStatus across a reconnect", () => {
    const tr = new FakeTransport();
    const conn = new CollabConnection({ doc: new Doc() }, tr);
    const seen: ConnectionStatus[] = [];
    conn.onStatus((s) => seen.push(s));
    conn.connect();
    tr.emit("open");
    tr.emit("closed");
    tr.emit("open");
    expect(seen).toEqual(["connected", "disconnected", "connected"]);
    conn.destroy();
  });

  it("retryNow() delegates to the transport (L6 'Retry now')", () => {
    const tr = new FakeTransport();
    const conn = new CollabConnection({ doc: new Doc() }, tr);
    conn.retryNow();
    conn.retryNow();
    expect(tr.retries).toBe(2);
    conn.destroy();
  });

  it("retryNow() is a safe no-op when the transport has no retryNow", () => {
    // A stable in-process transport (e.g. InMemoryNetwork) omits retryNow.
    const tr: Transport = {
      send() {},
      onMessage: () => () => {},
      connect() {},
      disconnect() {},
    };
    const conn = new CollabConnection({ doc: new Doc() }, tr);
    expect(() => conn.retryNow()).not.toThrow();
    conn.destroy();
  });
});
