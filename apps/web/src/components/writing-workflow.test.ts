import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { filterOverview, type OverviewThread } from "./CommentsOverview.js";
import { WritingGoals } from "./WritingGoals.js";
import { EditorPrefs } from "./EditorPrefs.js";

const open: OverviewThread = {
  id: "a", fileId: "main", filePath: "/intro.typ", anchorText: "Purpose",
  order: [0, 0], status: "open", orphaned: false, messageCount: 1,
};
const resolved: OverviewThread = { ...open, status: "resolved", id: "b" };
const detached = { ...resolved, fileId: "notes", filePath: "/notes.typ", orphaned: true, id: "c" };
const rows = [open, resolved, detached];

describe("comments overview filters", () => {
  it("matches quotes without losing detached threads across statuses", () => {
    expect(filterOverview(rows, "open", "", "  purPosE ", false)).toEqual({ live: [open], orphans: [detached] });
  });
  it("combines file and path with the status scope", () => {
    expect(filterOverview(rows, "resolved", "main", "intro", false)).toEqual({ live: [resolved], orphans: [] });
    expect(filterOverview(rows, "resolved", "main", "notes", false)).toEqual({ live: [], orphans: [] });
  });
  it("isolates detached threads", () => {
    expect(filterOverview(rows, "resolved", "", "", true)).toEqual({ live: [], orphans: [detached] });
  });
});

it("shows headroom, missing sections, and aggregate forbidden matches", () => {
  const html = renderToStaticMarkup(createElement(WritingGoals, {
    source: "first first second",
    constraints: { maxWords: 5, requiredSections: ["End"], forbiddenWords: ["first", "second"] },
  }));
  expect(html).toContain("2 left");
  expect(html).toContain('aria-valuenow="60"');
  expect(html).toContain("Missing");
  expect(html).toContain("Forbidden word matches · 3");
});

it("shows the real word count on an overrun without exceeding the bar scale", () => {
  const html = renderToStaticMarkup(createElement(WritingGoals, {
    source: "first second",
    constraints: { maxWords: 1, requiredSections: [], forbiddenWords: [] },
  }));
  expect(html).toContain('aria-valuenow="100"');
  expect(html).toContain('aria-valuetext="2 words, maximum 1"');
  expect(html).not.toContain("left");
});

it("disables increasing font size at the upper bound", () => {
  const html = renderToStaticMarkup(createElement(EditorPrefs, {
    open: true, embedded: true, prefs: { fontSize: 32, lineWrap: true },
    onChange() {}, onClose() {},
  }));
  expect(html).toContain('aria-label="Increase font size" disabled');
  expect(html).toContain("Reset to 13.5 px");
});
