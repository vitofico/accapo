import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ busy: false }));
vi.mock("react", () => ({
  useRef: (initial: unknown) => ({ current: initial }),
  useState: () => [
    state.busy,
    (busy: boolean) => {
      state.busy = busy;
    },
  ],
}));
import { LOOKUP_TIMEOUT_MS, useLookup } from "./use-lookup.js";

/** A service that accepts the connection and never answers. */
const silent = ((_url: string, init?: RequestInit) =>
  new Promise((_resolve, reject) => {
    init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
  })) as typeof fetch;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useLookup", () => {
  it("ends a cancelled lookup without a result or an error", async () => {
    const lookup = useLookup(silent);
    const pending = lookup.run((fetch) => fetch("https://service.example"));
    expect(state.busy).toBe(true);
    lookup.cancel();
    expect(state.busy).toBe(false);
    await expect(pending).resolves.toBeUndefined();
  });

  it("gives up on a silent service, for each request of the lookup", async () => {
    const slow = () =>
      new Promise<Response>((resolve) => setTimeout(resolve, 20_000));
    const answer = vi.fn(silent).mockImplementationOnce(slow);
    const lookup = useLookup(answer);
    const failed = vi.fn();
    void lookup
      .run(async (fetch) => {
        await fetch("https://service.example/1");
        await fetch("https://service.example/2");
      })
      .catch(failed);
    await vi.advanceTimersByTimeAsync(20_000 + LOOKUP_TIMEOUT_MS - 1);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledWith(
      new Error("The service did not answer in time."),
    );
    expect(state.busy).toBe(false);
  });

  it("drops the late answer of a lookup that another one replaced", async () => {
    let answer!: (value: string) => void;
    const lookup = useLookup(silent);
    const first = lookup.run(
      () => new Promise<string>((resolve) => (answer = resolve)),
    );
    const second = lookup.run(async () => "second");
    answer("first");
    expect(await Promise.all([first, second])).toEqual([undefined, "second"]);
  });
});
