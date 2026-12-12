import { expect, it } from "vitest";
import { validPortableWorkbench } from "@galley/collab";
import { emptyWorkbench, readWorkbench } from "./document-workbench.js";
import {
  applyVenue,
  reviewedVenue,
  venueOverrides,
  venueStatus,
  type Venue,
} from "./venue.js";
import { DEFAULT_SUBMISSION_PROFILE as limits } from "./pdf-submission.js";

const first = reviewedVenue({
  version: 1,
  name: "Proceedings",
  date: "2026-03-10",
  source: "https://example.org/limits",
  profile: { ...limits, maxPages: 10, paper: "a4" },
});
const second = reviewedVenue({
  version: 1,
  name: "Conference",
  profile: { ...limits, maxPages: 12, paper: "letter" },
});
const serialize = (submissionProfile: unknown) =>
  JSON.stringify({ ...emptyWorkbench(), submissionProfile });

it("retains the reviewed record across workbench export and keeps explicit manuscript overrides when switching venues", () => {
  const applied = applyVenue(limits, first);
  const changed = {
    ...applied,
    maxPages: 5,
    requireEmbeddedFonts: !applied.requireEmbeddedFonts,
  };
  const moved = applyVenue(changed, second);
  expect(moved).toMatchObject({
    maxPages: 5,
    paper: "letter",
    venue: { name: "Conference", profile: { maxPages: 12 } },
  });
  expect(venueOverrides(moved)).toEqual({
    maxPages: 5,
    requireEmbeddedFonts: !applied.requireEmbeddedFonts,
  });
  const restored = readWorkbench(serialize(moved)).submissionProfile!;
  expect(restored).toEqual(moved);
  expect(applyVenue(restored, first)).toEqual(changed);
  const custom = reviewedVenue({ ...second, name: "My venue", profile: moved });
  expect(custom.profile).not.toHaveProperty("venue");
  expect(readWorkbench(serialize(limits)).submissionProfile).toEqual(limits);
});

it("labels unknown, current, stale and future reviews without requiring source or date on older records", () => {
  expect(
    venueStatus(reviewedVenue({ ...second, date: "", source: "" })),
  ).toContain("unknown");
  expect(venueStatus(first, Date.parse("2026-03-14"))).toContain(
    "Author reviewed",
  );
  expect(venueStatus(first, Date.parse("2027-03-14"))).toContain("stale");
  expect(venueStatus(first, Date.parse("2025-03-14"))).toContain("future");
});

it("rejects malformed or extra metadata without relaxing portable limits", () => {
  for (const patch of [
    { version: 2 },
    { name: "" },
    { name: "x".repeat(161) },
    { privateNote: "omit" },
    { date: "2026-02-29" },
    { date: "not dated" },
    { source: "http://example.org" },
    { source: "https://user:pass@example.org" },
    { source: "https://" },
    { profile: { ...limits, maxPages: 0 } },
    { profile: { ...limits, venue: first } },
    { profile: { ...limits, privateNote: "omit" } },
  ]) {
    const venue = { ...first, ...patch } as Venue;
    expect(validPortableWorkbench(serialize({ ...limits, venue }))).toBe(false);
  }
  expect(() =>
    reviewedVenue({ ...first, source: "http://example.org" }),
  ).toThrow();
});

it("remembers a manuscript override even when the next venue has the same limit", () => {
  const local = { ...applyVenue(limits, first), maxPages: 12 };
  const transferred = applyVenue(local, second);
  expect(validPortableWorkbench(serialize(transferred))).toBe(true);
  const restored = readWorkbench(serialize(transferred)).submissionProfile!;
  expect(venueOverrides(restored)).toEqual({ maxPages: 12 });
  expect(applyVenue(restored, first)).toEqual(local);
  for (const overrideKeys of [["other"], ["paper", "paper"], "maxPages", ["venue"]]) {
    expect(validPortableWorkbench(serialize({ ...transferred, overrideKeys }))).toBe(false);
  }
});
