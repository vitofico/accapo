/**
 * Calls `stop` once `ms` pass without progress: a large transfer that keeps
 * moving can finish, a stalled one still ends.
 */
export function startStallTimeout(ms: number, stop: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(stop, ms);
  return {
    progress() {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = setTimeout(stop, ms);
    },
    clear() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
