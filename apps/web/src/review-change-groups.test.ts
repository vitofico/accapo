import { it, expect } from "vitest";
import {
  reviewChangeGroups,
  stageReviewChanges,
} from "./review-change-groups.js";
it("offers every distant change including edits with no rendered text", () => {
  const base = "A\nkeep1\nB\nkeep2\nC\nkeep3\nD\nkeep4\n// old config\n";
  const next = "AA\nkeep1\nBB\nkeep2\nCC\nkeep3\nDD\nkeep4\n// new config\n";
  const groups = reviewChangeGroups(base, next);
  expect(groups).toHaveLength(5);
  expect(groups.map((group) => group.current.line)).toEqual([1, 3, 5, 7, 9]);
  expect(stageReviewChanges(base, next, new Set([1]))).toBe(
    base.replace("\nB\n", "\nBB\n"),
  );
  expect(
    stageReviewChanges(base, next, new Set(groups.map((group) => group.id))),
  ).toBe(next);
  expect(stageReviewChanges(base, next, new Set())).toBe(base);
});
it("stages insertions, deletions and shifted line numbers exactly", () => {
  const base = "first\nold\nstable\nlast";
  const next = "new\nfirst\nstable\nLAST";
  const groups = reviewChangeGroups(base, next);
  expect(groups).toHaveLength(3);
  expect(stageReviewChanges(base, next, new Set([0, 1, 2]))).toBe(next);
});
