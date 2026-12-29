import { describe, it, expect } from "vitest";
import {
  defaultDesk,
  standard,
  assignCollection,
  belongs,
  rangeSelection,
  readDesk,
  readCriteria,
  matchRemote,
  deskKey,
  forgetProject,
} from "./library-desk.js";

const rows = ["a", "b", "c", "d"].map((id) => ({
  id,
  name: id,
  ownerId: "me",
  updatedAt: 100,
}));
describe("project library organization", () => {
  it("restores only readable lists and never conflates account scopes", () => {
    expect(readDesk("not-json")).toEqual(defaultDesk);
    expect(
      readDesk(
        JSON.stringify({
          opened: ["a", false, "a", "b"],
          collections: [null, { name: "Test", ids: [1, "a"] }],
        }),
      ),
    ).toMatchObject({
      opened: ["a", "b"],
      collections: [{ name: "Test", ids: ["a"] }],
    });
    expect(deskKey("account:a")).not.toBe(deskKey("local:a"));
    expect(readCriteria({ section: "unknown" })).toEqual(standard);
  });
  it("forgets a deleted project everywhere and keeps the others", () => {
    const desk = {
      ...defaultDesk,
      pins: ["a", "b"],
      opened: ["b", "a"],
      collections: [{ name: "Letters", ids: ["a", "c"] }],
    };
    expect(forgetProject(desk, "a")).toEqual({
      ...defaultDesk,
      pins: ["b"],
      opened: ["b"],
      collections: [{ name: "Letters", ids: ["c"] }],
    });
  });
  it("files a project in multiple collections without duplication", () => {
    let all = assignCollection([], "Letters", ["a", "b"]);
    all = assignCollection(all, " letters ", ["a"]);
    all = assignCollection(all, "Research", ["b", "c"]);
    expect(all).toHaveLength(2);
    const next = assignCollection(all, "Letters", ["b"], true);
    expect(next[0]?.ids).toEqual(["a"]);
    expect(next[1]?.ids).toEqual(["b", "c"]);
    expect(all[0]?.ids).toEqual(["a", "b"]);
  });
  it("combines a collection with ownership, age and backup status", () => {
    const desk = {
      ...defaultDesk,
      collections: assignCollection([], "Letters", ["a"]),
    };
    const criteria = {
      ...standard,
      ownership: "mine",
      storage: "attention",
      days: 7,
      section: "collection:Letters",
    } as const;
    const include = (row = rows[0]!, state = "assets", now = 200) =>
      belongs(row, criteria, desk, "me", state, now);
    expect(include()).toBe(true);
    expect(include(rows[1])).toBe(false);
    expect(include({ ...rows[0]!, ownerId: "other" })).toBe(false);
    expect(include(undefined, "local")).toBe(false);
    expect(include(undefined, "unconfirmed", 8 * 86400000)).toBe(false);
    expect(matchRemote("Notes", standard, "note", null)).toBe(true);
    expect(matchRemote("Notes", standard, "note", "work")).toBe(false);
    expect(matchRemote("Notes", criteria, "note", null)).toBe(false);
  });
  it("limits range selection to visible rows in either direction", () => {
    expect([...rangeSelection(rows, "d", "b", true, new Set())]).toEqual([
      "b",
      "c",
      "d",
    ]);
    expect([
      ...rangeSelection(rows, "a", "b", false, new Set(["a", "b", "d"])),
    ]).toEqual(["d"]);
    expect([...rangeSelection(rows, "gone", "d", true, new Set())]).toEqual([
      "d",
    ]);
  });
});
