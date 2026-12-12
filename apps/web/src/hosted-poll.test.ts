import { it, expect, vi } from "vitest";
import { hostedPolling, type PollState } from "./hosted-poll.js";
it("limits idle polls, pauses hidden tabs and wakes active runs", async () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = new EventTarget();
  let calls = 0,
    state: PollState = "idle";
  const scheduler = hostedPolling(
    async () => {
      calls++;
      scheduler.schedule(state);
    },
    doc,
    win,
  );
  try {
    scheduler.resume();
    await vi.advanceTimersByTimeAsync(3599999);
    expect(calls).toBe(60);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(3600000);
    expect(calls).toBe(60);
    state = "active";
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toBe(61);
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(62);
    state = "failed";
    win.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(5900);
    expect(calls).toBe(63);
  } finally {
    scheduler.stop();
    vi.useRealTimers();
  }
});
