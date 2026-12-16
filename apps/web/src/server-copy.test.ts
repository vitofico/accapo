import { afterEach, expect, it, vi } from "vitest";
import { Doc } from "yjs";
import type { CollabConnection } from "@galley/collab";
import { listServerCopies, watchServerCopyText } from "./server-copy.js";

afterEach(() => vi.useRealTimers());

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
