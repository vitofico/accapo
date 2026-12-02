import { describe, it, expect } from "vitest";
import {
  DOCK_IDS,
  DOCK_TITLES,
  initialDockState,
  openDock,
  closeDock,
  closeDockIf,
  openInsertTab,
  type DockState,
} from "./dock-state.js";

describe("initialDockState", () => {
  it("restores the Files panel when pinned", () => {
    expect(initialDockState(false)).toEqual({ open: "files", insertTab: "figure" });
  });

  it("respects an explicit prior files-closed choice", () => {
    expect(initialDockState(true).open).toBeNull();
  });
});

describe("openDock / closeDock / closeDockIf", () => {
  it("openDock is idempotent and exclusive", () => {
    const s = openDock({ open: "files", insertTab: "figure" }, "history");
    expect(s.open).toBe("history");
    expect(openDock(s, "history")).toEqual(s);
  });

  it("closeDock empties the dock", () => {
    expect(closeDock({ open: "insert", insertTab: "import" }).open).toBeNull();
  });

  it("closeDockIf only closes the panel it was issued for", () => {
    const history: DockState = { open: "history", insertTab: "figure" };
    expect(closeDockIf(history, "git")).toEqual(history); // stale close → no-op
    expect(closeDockIf(history, "history").open).toBeNull();
    expect(closeDockIf(history, "history", "files").open).toBe("files");
  });
});

describe("openInsertTab", () => {
  it("docks the insert panel at the requested tab", () => {
    const s = openInsertTab({ open: null, insertTab: "figure" }, "import");
    expect(s).toEqual({ open: "insert", insertTab: "import" });
  });

  it("switches tabs in place when the insert panel is already docked", () => {
    const s = openInsertTab({ open: "insert", insertTab: "import" }, "citation");
    expect(s).toEqual({ open: "insert", insertTab: "citation" });
  });

  it("replaces another docked panel", () => {
    expect(openInsertTab({ open: "files", insertTab: "figure" }, "figure").open).toBe("insert");
  });
});

describe("dock metadata", () => {
  it("every dockable panel has a card title", () => {
    for (const id of DOCK_IDS) expect(DOCK_TITLES[id]).toBeTruthy();
  });

  it("the editor-prefs dock is retired (#19.7 — prefs live on /settings)", () => {
    expect(DOCK_IDS).not.toContain("prefs");
    expect(DOCK_IDS).toEqual(["files", "search", "history", "git", "insert", "outline", "tools"]);
  });

  it("the document outline docks here (relocated from the center stats block)", () => {
    expect(DOCK_IDS).toContain("outline");
    expect(DOCK_TITLES.outline).toBe("Outline");
  });

  it("the in-document search panel docks here (Tier E #2)", () => {
    expect(DOCK_IDS).toContain("search");
    expect(DOCK_TITLES.search).toBe("Search");
  });
});
