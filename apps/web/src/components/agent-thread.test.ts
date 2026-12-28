import { describe, it, expect } from "vitest";
import {
  threadKey,
  loadThread,
  MAX_ENTRIES,
  THREAD_KEY_PREFIX,
  type ThreadEntry,
  type ThreadStorage,
} from "./agent-thread.js";

// Old single-thread histories are only READ now: agent-sessions.ts migrates them
// into a conversation, so a damaged or oversized store must never break startup.
const stored = (value: string | null): ThreadStorage => ({
  getItem: (key) => (key === threadKey("x") ? value : null),
  setItem: () => {},
  removeItem: () => {},
});
const entry = (i: number): ThreadEntry => ({ id: `t${i}`, request: `r${i}`, status: "finished", summary: "", at: i });

describe("threadKey", () => {
  it("namespaces under the galley.* convention by id", () => {
    expect(threadKey("room-abc")).toBe(`${THREAD_KEY_PREFIX}room-abc`);
  });

  it("falls back to a stable default id when none is given", () => {
    expect(threadKey()).toBe(threadKey(undefined));
    expect(threadKey()).toContain(THREAD_KEY_PREFIX);
  });
});

describe("loadThread", () => {
  it("reads only the target id's thread", () => {
    const storage = stored(JSON.stringify([entry(1), entry(2)]));
    expect(loadThread(storage, "x")).toEqual([entry(1), entry(2)]);
    expect(loadThread(storage, "y")).toEqual([]);
  });

  it("is empty when storage is missing or throws", () => {
    expect(loadThread(null, "x")).toEqual([]);
    const blocked = { ...stored(null), getItem: () => { throw new Error("blocked"); } };
    expect(loadThread(blocked, "x")).toEqual([]);
  });

  it("treats corrupt / non-array / wrong-shape JSON as empty (never throws)", () => {
    for (const raw of ["{not json", "42", '{"a":1}', '[{"junk":true},null,7]'])
      expect(loadThread(stored(raw), "x")).toEqual([]);
  });

  it("filters out malformed entries but keeps the valid ones", () => {
    const raw = JSON.stringify([entry(1), { request: "bad" }, { id: "z" }]);
    expect(loadThread(stored(raw), "x")).toEqual([entry(1)]);
  });

  it("enforces the retention cap on load", () => {
    const many = Array.from({ length: MAX_ENTRIES + 20 }, (_, i) => entry(i));
    const loaded = loadThread(stored(JSON.stringify(many)), "x");
    expect(loaded).toHaveLength(MAX_ENTRIES);
    expect(loaded[loaded.length - 1]?.request).toBe(`r${MAX_ENTRIES + 19}`);
  });
});
