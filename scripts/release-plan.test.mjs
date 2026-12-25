import { currentVersion, nextVersion, parseCalver } from "./calver.mjs";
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

test("daily sequences ignore monthly tags and reset at UTC midnight", () => {
  const tags = [
    "2026.12.99",
    "2026.12.24.20",
    "2026.12.25.9",
    "v2026.12.25.10",
  ];
  assert.equal(currentVersion(tags), "v2026.12.25.10");
  assert.equal(
    nextVersion(tags, new Date("2026-12-25T23:59Z")),
    "2026.12.25.11",
  );
  assert.equal(
    nextVersion(tags, new Date("2026-12-26T00:00Z")),
    "2026.12.26.1",
  );
  assert.equal(parseCalver("2026.02.29.1"), null);
  assert.equal(parseCalver("2026.12.25.0"), null);
});

test("retries reuse daily tags and image labels", () => {
  const version = "2026.12.25.1";
  assert.equal(
    selectReleaseVersion({
      headTags: [version],
      candidateVersion: version,
      nextVersion: "2026.12.26.1",
    }),
    version,
  );
});
