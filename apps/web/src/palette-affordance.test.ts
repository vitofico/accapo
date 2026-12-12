import { describe, it, expect } from "vitest";
import { paletteAffordance } from "./palette-affordance.js";

describe("paletteAffordance (CX-1)", () => {
  it("labels Search actions and shows its shortcut on desktop", () => {
    const a = paletteAffordance(false, true);
    expect(paletteAffordance(false, false).content).toBe("Search actions Ctrl+K");
    expect(a.content).toBe("Search actions ⌘K");
    expect(a.label).toBe("Search actions");
    // The wide tooltip keeps the shortcut hint.
    expect(a.title).toMatch(/⌘K/);
    expect(a.variantClass).toBe("pill-kbd");
  });

  it("shows a hamburger 'Menu' affordance on narrow — no keyboard jargon", () => {
    const a = paletteAffordance(true);
    // A universal menu glyph, not the ⌘ keycap a touch user can't press.
    expect(a.content).toBe("☰ Menu");
    expect(a.content).not.toMatch(/⌘|K/);
    // The accessible name reads as "the menu," not a shortcut.
    expect(a.label).toBe("Menu");
    expect(a.label).not.toMatch(/⌘|palette/i);
    // Tooltip carries no keyboard jargon either.
    expect(a.title).not.toMatch(/⌘|palette/i);
    expect(a.variantClass).toBe("pill-menu");
  });
});
