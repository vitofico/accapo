/** Artwork is independent of the colour skin and light/dark mode. */
export type BackgroundStyle = "paper-layers" | "ochre-corner" | "plain";
export const BACKGROUND_STORAGE_KEY = "galley.backgroundStyle";

export function resolveBackgroundStyle(stored: string | null): BackgroundStyle {
  // The legacy "artwork" value did not identify a particular illustration.
  if (stored === "plain" || stored === "ochre-corner") return stored;
  return "paper-layers";
}

export function readBackgroundStyle(): BackgroundStyle {
  try {
    return resolveBackgroundStyle(localStorage.getItem(BACKGROUND_STORAGE_KEY));
  } catch {
    return resolveBackgroundStyle(null);
  }
}

export function applyBackgroundStyle(style: BackgroundStyle): void {
  document.documentElement.dataset.backgroundStyle = style;
}

export function setBackgroundStyle(style: BackgroundStyle): void {
  applyBackgroundStyle(style);
  try {
    localStorage.setItem(BACKGROUND_STORAGE_KEY, style);
  } catch {
    // The preference still works for this session when storage is unavailable.
  }
}
