import { afterEach, expect, it, vi } from "vitest";
import { Doc } from "yjs";
import type { CollabConnection } from "@galley/collab";
import type * as HostedConnector from "./hosted-connector.js";
import {
  isCopyConfirmed,
  keepServerCopy,
  listServerCopies,
  recordCopyChange,
  uploadServerCopy,
  watchServerCopyText,
} from "./server-copy.js";
import { mintShareRoom } from "./share.js";

// A relay that has every update as soon as it is asked.
vi.mock("./hosted-connector.js", async (original) => ({
  ...(await original<typeof HostedConnector>()),
  openConnectorReplica: () => ({
    onSynced(done: () => void) {
      queueMicrotask(done);
      return () => {};
    },
    confirmPersisted: async () => true,
    destroy() {},
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("leaves a confirmed copy alone until the project, its name or its room changes", async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  const held = { id: "p", name: "Thesis" };
  const copy = {
    roomId: "room",
    projectId: "p",
    name: "Thesis",
    kind: "copy",
  } as const;
  const upload = (whileLoading = () => {}) =>
    uploadServerCopy(held, copy, "wss://relay.example", {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }),
      draftStore: (_name, doc) => ({
        whenSynced: Promise.resolve().then(async () => {
          doc.getText("main").insert(0, "draft");
          await vi.advanceTimersByTimeAsync(5);
          whileLoading();
        }),
        destroy() {},
      }),
    });

  // No change was ever recorded: an older tab may have edited without a trace.
  expect(await upload()).toBe("synced");
  expect(isCopyConfirmed(held, copy)).toBe(false);

  recordCopyChange("p");
  expect(isCopyConfirmed(held, copy)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await upload()).toBe("synced");
  expect(isCopyConfirmed(held, copy)).toBe(true);
  expect(isCopyConfirmed({ ...held, name: "Renamed" }, copy)).toBe(false);
  expect(isCopyConfirmed(held, { ...copy, roomId: "another" })).toBe(false);

  // An edit made while the copy was written is not in it.
  await vi.advanceTimersByTimeAsync(1);
  expect(await upload(() => recordCopyChange("p"))).toBe("synced");
  expect(isCopyConfirmed(held, copy)).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  expect(await upload()).toBe("synced");
  expect(isCopyConfirmed(held, copy)).toBe(true);
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
  expect(isCopyConfirmed(held, copy)).toBe(false);
});

it("uses the copy that a page closed meanwhile had just registered", async () => {
  const replica = { roomId: mintShareRoom(), projectId: "p", name: "Thesis", kind: "copy" };
  const answer = (listed: unknown[]) => async (url: string) =>
    url === "/auth/capability-rooms"
      ? { ok: false, status: 409, json: async () => ({ ok: false, code: "exists" }) }
      : { ok: true, status: 200, json: async () => ({ ok: true, replicas: listed }) };
  expect(await keepServerCopy("p", "Thesis", answer([replica]))).toEqual({ ok: true, copy: replica });
  expect(await keepServerCopy("p", "Thesis", answer([]))).toMatchObject({ ok: false });
});

it("shows a server copy only after the latest edit is acknowledged and retries after reconnect", async () => {
  vi.useFakeTimers();
  const doc = new Doc();
  const report = vi.fn();
  let loaded = () => {};
  let link: Parameters<CollabConnection["onStatus"]>[0] = () => {};
  const confirmations: Array<(confirmed: boolean) => void> = [];
  const connection: Parameters<typeof watchServerCopyText>[1] = {
    onSynced(handler) {
      loaded = handler;
      return () => {};
    },
    onStatus(handler) {
      link = handler;
      return () => {};
    },
    confirmPersisted: vi.fn(
      () => new Promise<boolean>((resolve) => confirmations.push(resolve)),
    ),
  };
  const stop = watchServerCopyText(doc, connection, report);
  try {
    loaded();
    await vi.advanceTimersByTimeAsync(400);
    expect(report).toHaveBeenLastCalledWith("uploading");
    doc.getText("main").insert(0, "new draft");
    confirmations[0]!(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(report).toHaveBeenLastCalledWith("uploading");
    confirmations[1]!(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenLastCalledWith("server");
    link("disconnected");
    expect(report).toHaveBeenLastCalledWith("unconfirmed");
    link("connected");
    await vi.advanceTimersByTimeAsync(400);
    confirmations[2]!(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenLastCalledWith("unconfirmed");
    await vi.advanceTimersByTimeAsync(4_000);
    confirmations[3]!(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenLastCalledWith("server");
  } finally {
    stop();
    doc.destroy();
  }
});

it("requires authoritative local-only exclusions for hosted search while retaining legacy library compatibility", async () => {
  const response = (body: unknown) => async () => ({
    ok: true,
    status: 200,
    json: async () => body,
  });
  expect(await listServerCopies(response({ replicas: [] }))).toEqual({
    ok: true,
    copies: [],
    localOnly: [],
  });
  expect((await listServerCopies(response({ replicas: [] }), true)).ok).toBe(
    false,
  );
  expect(
    (
      await listServerCopies(
        response({ replicas: [], localOnly: ["private", 123] }),
        true,
      )
    ).ok,
  ).toBe(false);
  expect(
    await listServerCopies(
      response({ replicas: [], localOnly: ["private"] }),
      true,
    ),
  ).toEqual({ ok: true, copies: [], localOnly: ["private"] });
});
