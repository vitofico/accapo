import { getActiveAuthUser, isAuthEnabled } from "./auth-gate.js";
import { loadLocalProfile } from "./local-profile.js";

/** The auth gate resolves before either the library or the owned editor mounts. */
export function libraryOwnerScope(
  config: unknown = (globalThis as { __GALLEY_CONFIG__?: unknown })
    .__GALLEY_CONFIG__,
): string | null {
  if (isAuthEnabled(config)) {
    const id = getActiveAuthUser()?.userId;
    return id ? "account:" + id : null;
  }
  return "local:" + loadLocalProfile().userId;
}

// Encoded segments contain no '/' and can be deleted by project across accounts.
export function libraryProjectPrefix(id: string): string {
  return encodeURIComponent(id) + "/";
}

export function libraryCacheKey(id: string, scope: string): string {
  return libraryProjectPrefix(id) + encodeURIComponent(scope);
}

export const ORGANIZATION_PREFIX = "galley.organization.v1.";
export const READING_PREFIX = "galley.library.reading.";
const EDITED_PREFIX = "galley.library.edited.";

export function recordLibraryEdit(id: string, scope: string | null): void {
  if (!scope) return;
  try {
    localStorage.setItem(
      EDITED_PREFIX + libraryCacheKey(id, scope),
      String(Date.now()),
    );
  } catch {
    // Blocked browser metadata must never interrupt editing.
  }
}

export function localEditTime(id: string, scope: string | null): number {
  if (!scope) return 0;
  try {
    const time = Number(
      localStorage.getItem(EDITED_PREFIX + libraryCacheKey(id, scope)),
    );
    return Number.isFinite(time) ? time : 0;
  } catch {
    return 0;
  }
}

export function forgetLibraryEdits(id: string): void {
  const prefixes = [EDITED_PREFIX, READING_PREFIX, ORGANIZATION_PREFIX].map(base => base + libraryProjectPrefix(id));
  try {
    for (const key of Object.keys(localStorage)) {
      if (prefixes.some(prefix => key.startsWith(prefix))) localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable in a restricted browser.
  }
}
