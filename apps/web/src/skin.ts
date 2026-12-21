/**
 * Skin controller — the palette-identity axis, orthogonal to theme.ts's mode.
 * Golden Ochre uses the bare :root. Studio, Plum Press and Aegean
 * use an explicit data-skin attribute. Importing the controller has no side effects.
 */
export type Skin = "golden-ochre" | "studio" | "press" | "aegean";

export const SKIN_STORAGE_KEY = "galley.skin";

export interface SkinStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface SkinRoot {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

const DATA_ATTR = "data-skin";
const DEFAULT_SKIN: Skin = "studio";

function isSkin(value: unknown): value is Skin {
  return value === "golden-ochre" || value === "studio" || value === "press" || value === "aegean";
}

export function resolveInitialSkin(opts: { stored: string | null }): Skin {
  return isSkin(opts.stored) ? opts.stored : DEFAULT_SKIN;
}

function defaultRoot(): SkinRoot {
  const doc = (globalThis as { document?: { documentElement?: SkinRoot } }).document;
  if (!doc || !doc.documentElement) {
    throw new Error("applySkin: no document available; pass an explicit root");
  }
  return doc.documentElement;
}

export function applySkin(skin: Skin, root?: HTMLElement): void {
  const target: SkinRoot = root ?? defaultRoot();
  if (skin === "golden-ochre") target.removeAttribute(DATA_ATTR);
  else target.setAttribute(DATA_ATTR, skin);
}

export interface SetSkinOptions {
  root?: HTMLElement;
  storage?: SkinStorage;
}

function defaultStorage(): SkinStorage | null {
  const s = (globalThis as { localStorage?: SkinStorage }).localStorage;
  return s ?? null;
}

export function setSkin(skin: Skin, opts: SetSkinOptions = {}): void {
  applySkin(skin, opts.root);
  try {
    (opts.storage ?? defaultStorage())?.setItem(SKIN_STORAGE_KEY, skin);
  } catch {
    /* persistence is best-effort */
  }
}
