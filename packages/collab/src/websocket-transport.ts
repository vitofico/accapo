/**
 * `WebSocketTransport` — a `Transport` (ADR-0008) over an INJECTED WebSocket.
 *
 * It references only the structural `WebSocket` interface, never a network
 * library, so `@galley/collab` stays dependency-free (the same injection
 * discipline as the WASM compiler): the browser passes `() => new WebSocket(url)`
 * and a Node test passes `() => new WS(url)` from the `ws` package.
 *
 * `CollabConnection.connect()` writes its handshake synchronously, before the
 * socket is open, so sends are buffered until the `open` event and then flushed.
 *
 * RECONNECTION (2026-06-15 audit): a dropped socket used to leave the transport
 * permanently `connected` with frames piling into a dead outbox. Now `close`/
 * `error` on a non-intentional drop emit `"closed"` and schedule a reconnect with
 * capped exponential backoff; each reopened socket emits `"open"` so the consumer
 * (`CollabConnection`) re-runs its sync handshake and the doc reconciles. The
 * outbox is bounded — a re-handshake re-syncs full state, so dropping the oldest
 * buffered frames during a long outage is safe and keeps memory bounded.
 */
import type { Transport, TransportStatus } from "./transport.js";

/** The slice of the standard WebSocket API this transport needs. */
export interface WebSocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: Uint8Array): void;
  close(): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export type WebSocketFactory = () => WebSocketLike;

/** Timer seam so tests can drive backoff deterministically (no real clock). */
export interface SchedulerLike {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Reconnect/backoff tuning. Sensible defaults; all overridable for tests. */
export interface ReconnectOptions {
  /** Reconnect on an unexpected drop. Default true. */
  enabled?: boolean;
  /** First backoff delay (ms). Default 500. */
  baseDelayMs?: number;
  /** Ceiling on the backoff delay (ms). Default 15_000. */
  maxDelayMs?: number;
  /** Backoff growth factor. Default 2. */
  factor?: number;
  /** Max buffered frames while the link is down (drop oldest past this). Default 1024. */
  maxOutboxFrames?: number;
  /** Leave policy close 1008 paused until the user retries. Default false. */
  stopOnPolicyViolation?: boolean;
}

const OPEN = 1; // WebSocket.OPEN

const DEFAULTS: Required<ReconnectOptions> = {
  enabled: true,
  baseDelayMs: 500,
  maxDelayMs: 15_000,
  factor: 2,
  maxOutboxFrames: 1024,
  stopOnPolicyViolation: false,
};

const defaultScheduler: SchedulerLike = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * The next reconnect delay: capped exponential growth, shortened by up to half
 * at random so that clients dropped together do not all come back together.
 */
export function reconnectDelay(
  opts: { baseDelayMs: number; maxDelayMs: number; factor: number },
  attempt: number,
  random: () => number,
): number {
  const nominal = Math.min(opts.maxDelayMs, opts.baseDelayMs * opts.factor ** attempt);
  return nominal * (0.5 + 0.5 * random());
}

/** A link that stays open this long counts as working, even without a message. */
const STABLE_LINK_MS = 5_000;

/**
 * Whether a link that just dropped had been of use. A relay that refuses a client
 * can only say so after the socket opened, so an open socket alone proves nothing.
 */
export function linkWorked(openedAt: number | undefined, received: boolean): boolean {
  return received || (openedAt !== undefined && Date.now() - openedAt >= STABLE_LINK_MS);
}

function asBytes(data: unknown): Uint8Array | undefined {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  return undefined;
}

export class WebSocketTransport implements Transport {
  private socket: WebSocketLike | undefined;
  private readonly handlers = new Set<(data: Uint8Array) => void>();
  private readonly statusHandlers = new Set<(status: TransportStatus) => void>();
  private readonly policyHandlers = new Set<() => void>();
  private readonly outbox: Uint8Array[] = [];
  private bound:
    | {
        open: (e: unknown) => void;
        message: (e: unknown) => void;
        close: (e: unknown) => void;
        error: (e: unknown) => void;
      }
    | undefined;
  /** True between `connect()` and `disconnect()` — i.e. we WANT a live link. */
  private wantConnected = false;
  private policyDenied = false;
  /** Pending reconnect timer handle, if any. */
  private reconnectTimer: unknown;
  /** Consecutive failed-link count, for exponential backoff. */
  private attempt = 0;
  private openedAt: number | undefined;
  private received = false;
  private readonly opts: Required<ReconnectOptions>;

  constructor(
    private readonly factory: WebSocketFactory,
    options?: {
      reconnect?: ReconnectOptions;
      scheduler?: SchedulerLike;
      /** Source of reconnect jitter, from 0 to 1 (tests). Defaults to Math.random. */
      random?: () => number;
    },
  ) {
    this.opts = { ...DEFAULTS, ...(options?.reconnect ?? {}) };
    this.scheduler = options?.scheduler ?? defaultScheduler;
    this.random = options?.random ?? Math.random;
  }

  private readonly scheduler: SchedulerLike;
  private readonly random: () => number;

  send(data: Uint8Array): void {
    if (this.policyDenied) return;
    const socket = this.socket;
    if (socket !== undefined && socket.readyState === OPEN) socket.send(data);
    else {
      this.outbox.push(data); // buffered until 'open'
      // Bound the buffer: a reconnect re-handshakes full state, so the oldest
      // raw-update frames are redundant — drop them rather than grow unbounded.
      while (this.outbox.length > this.opts.maxOutboxFrames) this.outbox.shift();
    }
  }

  onMessage(handler: (data: Uint8Array) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStatus(handler: (status: TransportStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onPolicyDenied(handler: () => void): () => void {
    this.policyHandlers.add(handler);
    return () => this.policyHandlers.delete(handler);
  }

  private emitStatus(status: TransportStatus): void {
    for (const h of [...this.statusHandlers]) h(status);
  }

  connect(): void {
    if (this.socket !== undefined) return;
    this.wantConnected = true;
    this.policyDenied = false;
    this.attempt = 0;
    this.openSocket();
  }

  /** Open (or re-open) the underlying socket and bind its lifecycle handlers. */
  private openSocket(): void {
    const socket = this.factory();
    socket.binaryType = "arraybuffer";
    this.openedAt = undefined;
    this.received = false;
    const open = (): void => {
      this.openedAt = Date.now();
      for (const frame of this.outbox.splice(0)) {
        if (socket.readyState === OPEN) socket.send(frame);
      }
      this.emitStatus("open");
    };
    const message = (event: unknown): void => {
      this.received = true;
      const data = asBytes((event as { data?: unknown }).data);
      if (data !== undefined) for (const h of [...this.handlers]) h(data);
    };
    const close = (event: unknown): void => {
      const code = (event as { code?: number } | undefined)?.code;
      this.handleDrop(socket, this.opts.stopOnPolicyViolation && code === 1008);
    };
    const error = (): void => {
      // The WebSocket API follows an error with a close event. Leave the close
      // listener installed when policy handling needs to inspect its code.
      if (!this.opts.stopOnPolicyViolation) this.handleDrop(socket);
    };
    socket.addEventListener("open", open);
    socket.addEventListener("message", message);
    socket.addEventListener("close", close);
    socket.addEventListener("error", error);
    this.bound = { open, message, close, error };
    this.socket = socket;
  }

  /**
   * A socket dropped unexpectedly (close/error). Unbind it, emit `"closed"`, and
   * schedule a backoff reconnect — unless we intentionally disconnected or
   * reconnection is disabled. Idempotent: a close after an error is ignored.
   */
  private handleDrop(socket: WebSocketLike, policyDenied = false): void {
    if (this.socket !== socket) return; // already handled / superseded
    this.unbind(socket);
    this.socket = undefined;
    this.policyDenied = policyDenied;
    if (policyDenied) {
      this.outbox.length = 0;
      for (const handler of [...this.policyHandlers]) handler();
    }
    this.emitStatus("closed");
    if (!this.wantConnected || !this.opts.enabled || policyDenied) return;
    if (linkWorked(this.openedAt, this.received)) this.attempt = 0;
    const delay = reconnectDelay(this.opts, this.attempt, this.random);
    this.attempt += 1;
    this.reconnectTimer = this.scheduler.setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.wantConnected && this.socket === undefined) this.openSocket();
    }, delay);
  }

  private unbind(socket: WebSocketLike): void {
    if (this.bound !== undefined) {
      socket.removeEventListener("open", this.bound.open);
      socket.removeEventListener("message", this.bound.message);
      socket.removeEventListener("close", this.bound.close);
      socket.removeEventListener("error", this.bound.error);
    }
    this.bound = undefined;
  }

  /**
   * L6: user-initiated "Retry now". Cancel any pending backoff timer, reset the
   * backoff, and re-open the socket immediately. No-op when we don't want a
   * connection (intentionally disconnected) or a socket already exists
   * (connecting/open) — only a DOWN link waiting on backoff is forced sooner, so
   * the button can't disturb a healthy or already-reconnecting link.
   */
  retryNow(): void {
    if (!this.wantConnected || this.socket !== undefined) return;
    if (this.reconnectTimer !== undefined) {
      this.scheduler.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.policyDenied = false;
    this.attempt = 0;
    this.openSocket();
  }

  disconnect(): void {
    this.wantConnected = false;
    this.policyDenied = false;
    if (this.reconnectTimer !== undefined) {
      this.scheduler.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const socket = this.socket;
    this.outbox.length = 0;
    if (socket === undefined) return;
    this.unbind(socket);
    this.socket = undefined;
    try {
      socket.close();
    } catch {
      // closing an already-closing socket is fine
    }
  }
}
