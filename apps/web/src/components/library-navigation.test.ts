import { describe, expect, it, vi } from "vitest";
import { collectionNameError, libraryCommands } from "./LibraryNavigation.js";
import {
  executePaletteCommand,
  flattenResults,
  paletteResults,
} from "./CommandPalette.js";

describe("library collections", () => {
  it("blocks empty and duplicate names before a change", () => {
    expect(collectionNameError("   ", "", [])).toBeTruthy();
    expect(collectionNameError("x".repeat(61), "", [])).toBeTruthy();
    expect(
      collectionNameError(" Physics ", "Teaching", ["physics", "Teaching"]),
    ).toBeTruthy();
    expect(collectionNameError("Caffe\u0300", "", ["Caffè"])).toBeTruthy();
    expect(collectionNameError("physics", "Physics", ["Physics"])).toBeNull();
    expect(collectionNameError("Science", "", ["Physics"])).toBeNull();
  });
});

describe("library command palette", () => {
  it("finds actions and projects through the same command registry", () => {
    const open = vi.fn();
    const create = vi.fn();
    const close = vi.fn();
    const items = libraryCommands({
      commands: [{ label: "Create project", shortcut: "Mod-n", run: create }],
      projects: [{ id: "p1", name: "Lecture notes", run: open }],
    });
    const results = (query: string) =>
      flattenResults(paletteResults(items, query));
    expect(results("")).toHaveLength(2);
    expect(results("crpr")[0]?.shortcut).toBe("Mod-n");
    expect(results("open lect")[0]?.id).toBe("open-project:p1");
    expect(results("!absent!")).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    executePaletteCommand(results("lecture notes")[0], close);
    expect(open).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("keeps every project addressable when labels coincide", () => {
    const noop = () => {};
    const items = libraryCommands({
      commands: [{ label: "Templates", run: noop }],
      projects: ["one", "two"].map((id) => ({
        id,
        name: "Templates",
        run: noop,
      })),
    });
    expect(new Set(items.map((item) => item.id)).size).toBe(3);
  });
});
