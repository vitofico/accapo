/**
 * Keyboard control + command surface core (roadmap #11.7).
 *
 * A tiny, dependency-light keymap: pure matching/formatting helpers plus a thin
 * React hook for reserved and bubbling window keydown events. The actual
 * action handlers (Export, Run agent, toggle panes, zoom…) live in the editor
 * shells and are bound by the coordinator during the integration sweep — this
 * module only provides the reusable machinery and the data shape.
 *
 * The matcher and formatter are PURE so they can be unit-tested without a
 * browser; the hook is a thin wrapper that is default-off-friendly (the host
 * decides when to enable it).
 */
import { useEffect } from "react";

/** A single bindable command. */
export interface Shortcut {
  /** Stable identifier (also used as a React key). */
  id: string;
  /** Chord spec, e.g. `"Mod-e"`, `"Mod-Enter"`, `"?"`. `Mod` = ⌘ on mac, Ctrl elsewhere. */
  keys: string;
  /** Human label for the command sheet. */
  label: string;
  /** Optional grouping bucket for the sheet (e.g. "File", "View"). */
  group?: string;
  /**
   * When true the binding fires even while focus is inside a text field /
   * contentEditable (e.g. the help key). Defaults to false: editable focus
   * suppresses the binding so typing is never hijacked.
   */
  global?: boolean;
  /** Reserve a workspace chord before an embedded editor handles it. */
  capture?: boolean;
  /** The action to run on a match. */
  run: () => void;
}

/** The minimal keyboard-event shape the pure matcher needs. */
export interface KeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** The physical key, for layouts whose letters are not Latin. */
  code?: string;
}

/** Canonical modifier order so chord specs compare regardless of authoring order. */
const MOD_ORDER = ["mod", "alt", "shift"] as const;

/**
 * Normalize a chord spec to a canonical, case-folded form:
 * modifiers (mod/alt/shift) sorted into a fixed order, then the base key
 * lower-cased. `"Shift-Mod-E"` → `"mod-shift-e"`.
 */
export function normalizeKeys(keys: string): string {
  const parts = keys.split("-");
  const base = parts[parts.length - 1] ?? "";
  const mods = new Set(parts.slice(0, -1).map((p) => p.toLowerCase()));
  const ordered = MOD_ORDER.filter((m) => mods.has(m));
  return [...ordered, base.toLowerCase()].join("-");
}

/** The base key of an event. Greek and Cyrillic letters fall back to the Latin
 * letter printed on the same physical key. */
function eventKey(event: KeyEventLike): string {
  const latin = /^Key([A-Z])$/.exec(event.code ?? "")?.[1];
  const key = latin && /^[^\x00-\x7f]$/.test(event.key) ? latin : event.key;
  return key.toLowerCase();
}

/**
 * Build the normalized chord that an actual event represents. Mirrors
 * {@link normalizeKeys} so the two can be string-compared. `Mod` is ⌘ on a Mac
 * and Ctrl elsewhere. The other of the two keys belongs to the system, for
 * example Ctrl+E for the end of a line on a Mac, so it never matches.
 */
function eventChord(event: KeyEventLike, isMac: boolean): string | undefined {
  if (isMac ? event.ctrlKey : event.metaKey) return undefined;
  const key = eventKey(event);
  const mods: string[] = [];
  if (isMac ? event.metaKey : event.ctrlKey) mods.push("mod");
  if (event.altKey) mods.push("alt");
  // Many layouts need Shift to type a punctuation mark, for example "/".
  if (event.shiftKey && !/^[^\p{L}\p{N}\s]$/u.test(key)) mods.push("shift");
  return [...mods, key].join("-");
}

/** PURE: whether `event` is the chord `keys`, for surfaces with one binding. */
export function matchesKeys(
  event: KeyEventLike,
  keys: string,
  isMac = detectMac(),
): boolean {
  return normalizeKeys(keys) === eventChord(event, isMac);
}

/**
 * PURE: return the first shortcut whose chord matches `event`, or undefined.
 * Letter keys are case-insensitive; shift (on letters) and alt must match
 * exactly (so `Mod-e` does not swallow `Mod-Shift-e`).
 */
export function matchShortcut(
  event: KeyEventLike,
  shortcuts: readonly Shortcut[],
  isMac = detectMac(),
): Shortcut | undefined {
  return shortcuts.find((s) => matchesKeys(event, s.keys, isMac));
}

const KEY_GLYPHS_MAC: Record<string, string> = {
  enter: "↩",
  escape: "⎋",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  backspace: "⌫",
  tab: "⇥",
  " ": "Space",
};

/** Title-case a bare key for the non-mac label (`enter` → `Enter`, `e` → `E`). */
function prettyBase(base: string, isMac: boolean): string {
  if (base.length === 1) return base.toUpperCase();
  if (isMac && KEY_GLYPHS_MAC[base]) return KEY_GLYPHS_MAC[base];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/**
 * PURE: pretty-print a chord for display. Mac → glyphs with no separators
 * (`⇧⌘E`); other platforms → `Ctrl+Shift+E`.
 */
export function formatKeys(keys: string, isMac: boolean): string {
  const norm = normalizeKeys(keys);
  const parts = norm.split("-");
  const base = parts[parts.length - 1] ?? "";
  const mods = new Set(parts.slice(0, -1));

  if (isMac) {
    // Mac convention: ⌃⌥⇧⌘ then the key, concatenated.
    let out = "";
    if (mods.has("alt")) out += "⌥";
    if (mods.has("shift")) out += "⇧";
    if (mods.has("mod")) out += "⌘";
    return out + prettyBase(base, true);
  }

  const segs: string[] = [];
  if (mods.has("mod")) segs.push("Ctrl");
  if (mods.has("alt")) segs.push("Alt");
  if (mods.has("shift")) segs.push("Shift");
  segs.push(prettyBase(base, false));
  return segs.join("+");
}

/** True when the keystroke target is a text input / contentEditable surface. */
function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable === true) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** The full event shape the keydown handler consumes (event-like + DOM bits). */
interface HandlerEvent extends KeyEventLike {
  defaultPrevented?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  preventDefault: () => void;
  target: unknown;
}

/**
 * Build the keydown handler used by {@link useShortcuts}. Exported so the
 * matching + editable-guard + preventDefault behaviour is unit-testable without
 * a DOM. On a match it runs the command and calls `preventDefault`; non-global
 * bindings are suppressed while focus is in an editable element. Holding the
 * keys down runs the command once.
 */
export function createKeydownHandler(
  shortcuts: readonly Shortcut[],
  isMac = detectMac(),
): (event: HandlerEvent) => void {
  return (event: HandlerEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    // A dialog opened beside the editor, such as Add citation, leaves the shortcuts on.
    if (typeof document !== "undefined" && document.querySelector('[aria-modal="true"], dialog:modal')) return;
    const hit = matchShortcut(event, shortcuts, isMac);
    if (!hit) return;
    if (!hit.global && isEditableTarget(event.target)) return;
    event.preventDefault();
    if (!event.repeat) hit.run();
  };
}

export function detectMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad|ipod/i.test(nav.platform || nav.userAgentData?.platform || "");
}

/**
 * Attach window keydown listeners that dispatches to `shortcuts`.
 * Re-binds when the list or `enabled` changes and cleans up on unmount. When
 * `enabled` is false no listener is attached at all (default-off friendly — the
 * host decides when the layer is live).
 */
export function useShortcuts(
  shortcuts: readonly Shortcut[],
  opts?: { enabled?: boolean },
): void {
  const enabled = opts?.enabled ?? true;
  useEffect(() => {
    if (!enabled) return;
    const reserved = shortcuts.filter((s) => s.capture);
    const capture = createKeydownHandler(reserved);
    const bubble = createKeydownHandler(shortcuts.filter((s) => !s.capture));
    if (reserved.length) window.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", bubble);
    return () => {
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keydown", bubble);
    };
  }, [shortcuts, enabled]);
}
