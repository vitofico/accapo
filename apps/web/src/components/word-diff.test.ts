import { it, expect } from "vitest";
import { wordDiff } from "./word-diff.js";
it("isolates a changed number and removed negation without highlighting the whole paragraph", () => {
  const before =
    "A long paragraph does not report 42 valid results in this study.";
  const after = "A long paragraph does report 43 valid results in this study.";
  const old = wordDiff(before, after, "before");
  expect(
    old
      .filter((part) => part.changed)
      .map((part) => part.text)
      .join(""),
  ).toMatch(/not.*42/);
  expect(
    old
      .filter((part) => !part.changed)
      .map((part) => part.text)
      .join(""),
  ).toContain("A long paragraph");
  expect(
    wordDiff(before, after, "after")
      .filter((part) => part.changed)
      .map((part) => part.text)
      .join(""),
  ).toContain("43");
});
