import { detectMac, formatKeys } from "./use-shortcuts.js";
import { ui } from "./ui-locale.js";
/**
 * CX-1 — how the command-palette trigger pill presents itself.
 *
 * Desktop labels the search action and shows its shortcut. Phone layouts use
 * a labeled Menu to reach commands that would appear in the desktop navigator.
 *
 * Same button, same testid, same action — only the affordance (glyph + label)
 * changes with the layout. Pure so the mapping is unit-pinned.
 */
export interface PaletteAffordance {
  /** Visible glyph/text inside the button. */
  readonly content: string;
  /** Accessible name (aria-label). */
  readonly label: string;
  /** Tooltip text — keeps the shortcut hint on wide, mirrors the label on narrow. */
  readonly title: string;
  /** Extra class beyond `pill-icon-btn` — keycap styling only on wide. */
  readonly variantClass: string;
}

export function paletteAffordance(narrow: boolean, isMac = detectMac()): PaletteAffordance {
  const keys = formatKeys("Mod-k", isMac);
  return narrow
    ? { content: "☰ Menu", label: "Menu", title: "Menu", variantClass: "pill-menu" }
    : {
        content: `${ui("Search actions")} ${keys}`,
        label: ui("Search actions"),
        title: `${ui("Search actions")} (${keys})`,
        variantClass: "pill-kbd",
      };
}
