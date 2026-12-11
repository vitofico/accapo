/** Separate total and post-token idle deadlines, always composed with user Stop. */
export function modelDeadline(
  parent?: AbortSignal,
  totalMs = 300_000,
  idleMs = 60_000,
): { signal: AbortSignal; activity(): void; check(): void; dispose(): void } {
  totalMs = Number.isFinite(totalMs) && totalMs > 0 ? totalMs : 300_000;
  idleMs = Number.isFinite(idleMs) && idleMs > 0 ? idleMs : 60_000;
  const controller = new AbortController();
  let timeout: Error | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const abort = () => controller.abort(parent?.reason);
  if (parent?.aborted) abort();
  else parent?.addEventListener("abort", abort, { once: true });
  const total = setTimeout(() => {
    timeout = new Error(
      `Model total timeout after ${totalMs} ms. No automatic retry was made.`,
    );
    controller.abort(timeout);
  }, totalMs);
  return {
    signal: controller.signal,
    activity() {
      clearTimeout(idle);
      idle = setTimeout(() => {
        timeout = new Error(
          `Model stream idle timeout after ${idleMs} ms. No automatic retry was made.`,
        );
        controller.abort(timeout);
      }, idleMs);
    },
    check() {
      if (timeout) throw timeout;
    },
    dispose() {
      clearTimeout(total);
      clearTimeout(idle);
      parent?.removeEventListener("abort", abort);
    },
  };
}
