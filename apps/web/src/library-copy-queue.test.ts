import { afterEach, expect, it, vi } from "vitest";
import { startLibraryCopyQueue } from "./library-copy-queue.js";
import { uploadServerCopy } from "./server-copy.js";

afterEach(() => vi.useRealTimers());
it("a stuck draft cannot block later healthy projects and stop releases active work", async () => {
  vi.useFakeTimers();
  const finished: string[] = [];
  const signals: AbortSignal[] = [];
  const failed: string[] = [];
  const queue = startLibraryCopyQueue(
    [{ id: "stuck" }, { id: "healthy" }, { id: "last" }],
    async (item, signal) => {
      signals.push(signal);
      if (item.id === "stuck") await new Promise(() => {});
      else finished.push(item.id);
    },
    { timeoutMs: 100, onFailure: (item) => failed.push(item.id) },
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(finished).toEqual(["healthy", "last"]);
  await vi.advanceTimersByTimeAsync(100);
  await queue.done;
  expect(failed).toEqual(["stuck"]);
  expect(signals[0]!.aborted).toBe(true);
});
it("a large project may take longer than the limit while its assets keep arriving", async () => {
  vi.useFakeTimers();
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const finished: string[] = [];
  const failed: string[] = [];
  const queue = startLibraryCopyQueue(
    [{ id: "large" }, { id: "stalled" }],
    async (item, _signal, progress) => {
      for (let asset = 0; asset < 5; asset++) {
        await wait(item.id === "stalled" && asset === 3 ? 31_000 : 20_000);
        progress();
      }
      finished.push(item.id);
    },
    { onFailure: (item) => failed.push(item.id) },
  );
  await vi.advanceTimersByTimeAsync(100_000);
  await queue.done;
  expect(finished).toEqual(["large"]);
  expect(failed).toEqual(["stalled"]);
});
it("cancels deleted queued projects and active tasks on unmount", async () => {
  const started: string[] = [];
  const signals: AbortSignal[] = [];
  const queue = startLibraryCopyQueue(
    [{ id: "first" }, { id: "deleted" }],
    async (item, signal) => {
      started.push(item.id);
      signals.push(signal);
      await new Promise(() => {});
    },
    { concurrency: 1 },
  );
  queue.cancel("deleted");
  queue.stop();
  await queue.done;
  expect(started).toEqual(["first"]);
  expect(signals[0]!.aborted).toBe(true);
});
it("upload cancellation destroys a draft whose hydration never resolves", async () => {
  const controller = new AbortController();
  const destroy = vi.fn();
  const upload = uploadServerCopy(
    { id: "stuck", name: "Stuck" },
    undefined,
    "ws://test",
    {
      signal: controller.signal,
      draftStore: () => ({ whenSynced: new Promise(() => {}), destroy }),
    },
  );
  controller.abort();
  expect(await upload).toBe("failed");
  expect(destroy).toHaveBeenCalledOnce();
});
