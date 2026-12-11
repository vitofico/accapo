import { test } from "node:test";
import assert from "node:assert/strict";
import { selectReleaseVersion } from "./release-plan.mjs";
test("a retry reuses durable candidate/tag version across every publication boundary", () => {
  const original = "2026.12.3",
    nextVersion = "2026.12.9";
  assert.equal(
    selectReleaseVersion({ headTags: [], nextVersion: original }),
    original,
  );
  // Image pushed, but tag creation interrupted; unrelated tags have since advanced.
  assert.equal(
    selectReleaseVersion({
      headTags: [],
      candidateVersion: original,
      nextVersion,
    }),
    original,
  );
  // Tag exists, release/manifest/stable are independently retryable.
  assert.equal(
    selectReleaseVersion({
      headTags: [original],
      candidateVersion: original,
      nextVersion,
    }),
    original,
  );
  assert.equal(
    selectReleaseVersion({ headTags: [original], nextVersion }),
    original,
  );
  assert.throws(
    () =>
      selectReleaseVersion({
        headTags: [original],
        candidateVersion: nextVersion,
        nextVersion,
      }),
    /disagree/,
  );
  assert.throws(
    () =>
      selectReleaseVersion({
        headTags: [],
        candidateVersion: original,
        nextVersion,
        otherCommitTags: [original],
      }),
    /different commit/,
  );
});
