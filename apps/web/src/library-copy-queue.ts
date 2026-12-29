import { startStallTimeout } from "./stall-timeout.js";

/**
 * Bounded background work. Every item has its own cancellation, and a deadline
 * that `run` restarts by reporting progress.
 */
export function startLibraryCopyQueue<T extends { id: string }>(
  items: readonly T[],
  run: (item: T, signal: AbortSignal, progress: () => void) => Promise<void>,
  options: {
    concurrency?: number;
    timeoutMs?: number;
    onFailure?: (item: T) => void;
  } = {},
) {
  const active = new Map<string, AbortController>();
  const cancelled = new Set<string>();
  let stopped = false;
  let next = 0;
  const worker = async () => {
    while (!stopped && next < items.length) {
      const item = items[next++]!;
      if (cancelled.has(item.id)) continue;
      const controller = new AbortController();
      active.set(item.id, controller);
      const deadline = startStallTimeout(options.timeoutMs ?? 30_000, () => controller.abort());
      let abort: (() => void) | undefined;
      try {
        const aborted = new Promise<never>((_, reject) => {
          abort = () => reject(new Error("Background copy cancelled"));
          controller.signal.addEventListener("abort", abort, { once: true });
        });
        await Promise.race([run(item, controller.signal, deadline.progress), aborted]);
      } catch {
        if (!stopped && !cancelled.has(item.id)) options.onFailure?.(item);
      } finally {
        deadline.clear();
        if (abort) controller.signal.removeEventListener("abort", abort);
        active.delete(item.id);
      }
    }
  };
  const done = Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(options.concurrency ?? 2, 4)) },
      worker,
    ),
  );
  return {
    done,
    cancel(id: string) {
      cancelled.add(id);
      active.get(id)?.abort();
    },
    stop() {
      stopped = true;
      for (const controller of active.values()) controller.abort();
    },
  };
}
