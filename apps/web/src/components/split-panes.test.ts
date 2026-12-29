import { describe, it, expect } from "vitest";
import { buildTrackList } from "./SplitPanes.js";
import type { ColName } from "../usePanes.js";

const COLS: ColName[] = ["editor", "center", "sidebar"];

const collapsedIn = (set: ColName[]) => (c: ColName) => set.includes(c);

describe("buildTrackList", () => {
  it("nothing collapsed: 3 pane tracks interleaved with 2 splitter tracks", () => {
    expect(buildTrackList(COLS, collapsedIn([]))).toEqual([
      "var(--col-editor)", "6px",
      "var(--col-center)", "6px",
      "var(--col-sidebar)",
    ]);
  });

  it("editor collapsed: its joint is dropped entirely — no 0px ghost track", () => {
    const tracks = buildTrackList(COLS, collapsedIn(["editor"]));
    expect(tracks).toEqual([
      "var(--col-editor)",
      "var(--col-center)", "6px",
      "var(--col-sidebar)",
    ]);
    // The regression guard: no dead splitter track, and the next pane follows directly.
    expect(tracks).not.toContain("0px");
  });

  it("center collapsed: one splitter joins the editor to the sidebar", () => {
    const tracks = buildTrackList(COLS, collapsedIn(["center"]));
    expect(tracks).toEqual([
      "var(--col-editor)",
      "var(--col-center)", "6px",
      "var(--col-sidebar)",
    ]);
  });

  it("honors a custom splitterPx (the param is real)", () => {
    const tracks = buildTrackList(COLS, collapsedIn([]), 8);
    expect(tracks.filter((t) => t === "8px").length).toBe(2);
    expect(tracks).not.toContain("6px");
  });

  it("sidebar collapsed: the center|sidebar joint is dropped", () => {
    const tracks = buildTrackList(COLS, collapsedIn(["sidebar"]));
    expect(tracks).toEqual([
      "var(--col-editor)", "6px",
      "var(--col-center)",
      "var(--col-sidebar)",
    ]);
    expect(tracks).not.toContain("0px");
  });
});
