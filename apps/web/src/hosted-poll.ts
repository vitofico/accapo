export type PollState = "active" | "idle" | "failed";

/** Do not wake hidden tabs just to refresh an idle account. */
export function hostedPolling(
  refresh: () => Promise<void>,
  visibility: Pick<
    Document,
    "hidden" | "addEventListener" | "removeEventListener"
  > = document,
  focus: Pick<Window, "addEventListener" | "removeEventListener"> = window,
) {
  let stopped = false,
    failures = 0,
    pending = false;
  let timer: ReturnType<typeof setTimeout>;
  function schedule(state: PollState) {
    clearTimeout(timer);
    if (stopped || visibility.hidden) return;
    failures = state === "failed" ? Math.min(failures + 1, 6) : 0;
    const delay = failures
      ? 3000 * 2 ** failures * (1 + Math.random() * 0.2)
      : state === "active"
        ? 3000
        : 60000;
    timer = setTimeout(resume, delay);
  }
  function resume() {
    clearTimeout(timer);
    if (stopped || visibility.hidden || pending) return;
    pending = true;
    void refresh().finally(() => {
      pending = false;
    });
  }
  visibility.addEventListener("visibilitychange", resume);
  focus.addEventListener("focus", resume);
  return {
    schedule,
    resume,
    stop() {
      stopped = true;
      clearTimeout(timer);
      visibility.removeEventListener("visibilitychange", resume);
      focus.removeEventListener("focus", resume);
    },
  };
}
