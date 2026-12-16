import { describe, expect, it } from "vitest";
import { readerMatches, rangeIssue } from "./proof-tools.js";

describe("rendered proof search", () => {
  const pages = [
    [{ text: "🍵 abc AbC" }, { text: ".+" }],
    [],
    [{ text: "abc" }],
  ];
  it("finds positions in physical page and UTF-16 order", () => {
    expect(readerMatches(pages, "abc", false)).toEqual([
      { page: 0, run: 0, start: 3, end: 6 },
      { page: 0, run: 0, start: 7, end: 10 },
      { page: 2, run: 0, start: 0, end: 3 },
    ]);
  });
  it("matches case, punctuation and literals", () => {
    expect(readerMatches(pages, "AbC", true)).toHaveLength(1);
    expect(readerMatches(pages, ".+", false)).toEqual([
      { page: 0, run: 1, start: 0, end: 2 },
    ]);
    expect(readerMatches(pages, "  ", false)).toEqual([]);
  });
  it("retains a sentinel for capped matches", () => {
    expect(
      readerMatches([[{ text: "a".repeat(5000) }]], "a", true),
    ).toHaveLength(1001);
  });
});

describe("page ranges", () => {
  it.each([
    ["1", "1"],
    ["1", "2"],
    ["2", "2"],
  ])("allows pages %s to %s", (a, b) => {
    expect(rangeIssue(a, b, 2)).toBe("");
  });
  it.each([
    ["", "1"],
    ["1", "3"],
    ["1.5", "2"],
    ["0", "1"],
  ])("rejects pages %s to %s", (a, b) => {
    expect(rangeIssue(a, b, 2)).toContain("1 to 2");
  });
  it("distinguishes reverse order", () => {
    expect(rangeIssue("2", "1", 2)).toContain("Last page");
  });
});
