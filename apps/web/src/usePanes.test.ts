import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  DEFAULTS,
  PANES_KEY,
  defaultState,
  sanitize,
  loadState,
  saveState,
  resizeAt,
  pxToFr,
  gridVars,
} from "./usePanes.js";

/** A tiny in-memory localStorage so the pure persistence helpers are testable. */
function installMemoryStorage(): Record<string, string> {
  const backing: Record<string, string> = {};
  const store = {
    getItem: (k: string) => (k in backing ? backing[k] : null),
    setItem: (k: string, v: string) => {
      backing[k] = String(v);
    },
    removeItem: (k: string) => {
      delete backing[k];
    },
    clear: () => {
      for (const k of Object.keys(backing)) delete backing[k];
    },
  };
  vi.stubGlobal("localStorage", store);
  return backing;
}

describe("defaults", () => {
  it("tiles editor/center/sidebar only (files lives in the dock)", () => {
    const s = defaultState();
    expect(s).toEqual({ sizes: { editor: 0.88, center: 1.24, sidebar: 0.92 }, collapsed: {} });
    expect(gridVars(s.sizes, s.collapsed)).toEqual({
      "--col-editor": "0.88fr",
      "--col-center": "1.24fr",
      "--col-sidebar": "0.92fr",
    });
  });
});

describe("resizeAt (drag math)", () => {
  it("moves weight from the right column into the left one, conserving the joint total", () => {
    const sizes = { ...DEFAULTS };
    const next = resizeAt(sizes, "editor", "center", 0.3); // editor|center joint
    expect(next.editor).toBeCloseTo(1.18);
    expect(next.center).toBeCloseTo(0.94);
    // sidebar untouched; total of the pair preserved
    expect(next.sidebar).toBe(0.92);
    expect(next.editor! + next.center!).toBeCloseTo(2.12);
  });

  it("clamps so neither side drops below the minimum", () => {
    const sizes = { ...DEFAULTS };
    const next = resizeAt(sizes, "editor", "center", -999); // drag editor to nothing
    expect(next.editor).toBeGreaterThanOrEqual(0.18);
    expect(next.editor! + next.center!).toBeCloseTo(2.12); // total still conserved
  });

  it("resizes two columns with a hidden one between them", () => {
    const next = resizeAt(DEFAULTS, "editor", "sidebar", 0.3);
    expect(next.editor).toBeCloseTo(1.18);
    expect(next.sidebar).toBeCloseTo(0.62);
    expect(next.center).toBe(DEFAULTS.center);
  });
});

describe("pxToFr", () => {
  it("maps a pixel delta to an fr delta against the visible fr total", () => {
    const sizes = { ...DEFAULTS }; // visible total = 3.04
    // Half the container width => half the fr total.
    expect(pxToFr(sizes, ["editor", "center", "sidebar"], 500, 1000)).toBeCloseTo(3.04 / 2);
  });

  it("ignores hidden columns in the visible total", () => {
    const sizes = { ...DEFAULTS }; // visible total = 2.12
    expect(pxToFr(sizes, ["editor", "center"], 1000, 1000)).toBeCloseTo(2.12);
  });

  it("returns 0 for a zero-width container", () => {
    expect(pxToFr(DEFAULTS, ["editor", "center"], 100, 0)).toBe(0);
  });
});

describe("collapse", () => {
  it("a collapsed column emits 0fr from gridVars", () => {
    const vars = gridVars(DEFAULTS, { sidebar: true, files: true });
    expect(vars["--col-sidebar"]).toBe("0fr");
    expect(vars["--col-files"]).toBeUndefined(); // no column of its own
    expect(vars["--col-editor"]).toBe("0.88fr");
  });
});

describe("sanitize", () => {
  it("drops unknown columns and clamps undersized ones", () => {
    const s = sanitize({
      sizes: { editor: 0.0001, center: 2, bogus: 9 },
      collapsed: { sidebar: true, bogus: true },
    });
    expect(s.sizes.editor).toBeGreaterThanOrEqual(0.18);
    expect(s.sizes.center).toBe(2);
    expect((s.sizes as Record<string, unknown>).bogus).toBeUndefined();
    expect(s.collapsed).toEqual({ sidebar: true });
  });

  it("returns defaults for garbage", () => {
    expect(sanitize(null)).toEqual(defaultState());
    expect(sanitize(42)).toEqual(defaultState());
  });

  it("only honours collapse flags for collapsible columns", () => {
    const s = sanitize({ collapsed: { editor: true } });
    expect(s.collapsed).toEqual({});
  });
});

describe("persistence round-trip", () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it("loadState returns defaults when nothing is stored", () => {
    expect(loadState()).toEqual(defaultState());
  });

  it("fresh workspace can start with the agent collapsed without changing existing choices", () => {
    expect(loadState(["sidebar"]).collapsed.sidebar).toBe(true);
    saveState({ sizes: { ...DEFAULTS }, collapsed: {} });
    expect(loadState(["sidebar"]).collapsed.sidebar).toBeUndefined();
  });

  it("saveState then loadState restores sizes + collapsed", () => {
    const state = { sizes: { editor: 1.5, center: 0.8, sidebar: 0.74 }, collapsed: { sidebar: true } };
    saveState(state);
    expect(loadState()).toEqual(state);
  });

  it("restores what earlier versions saved, beside the layouts they had", () => {
    localStorage.setItem(PANES_KEY, JSON.stringify({
      single: { sizes: { editor: 2 }, collapsed: {} },
      rail: { sizes: { editor: 1.5, center: 0.8, sidebar: 0.74 }, collapsed: { files: true } },
    }));
    const restored = loadState();
    expect(restored).toEqual({
      sizes: { editor: 1.5, center: 0.8, sidebar: 0.74 },
      collapsed: { files: true },
    });
    // Saved again under the same name, so an earlier version still finds it.
    saveState(restored);
    expect(JSON.parse(localStorage.getItem(PANES_KEY)!).rail).toEqual(restored);
  });

  it("survives a corrupt payload (falls back to defaults)", () => {
    localStorage.setItem(PANES_KEY, "{not json");
    expect(loadState()).toEqual(defaultState());
  });
});
