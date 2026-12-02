/** Restore the pinned Contents drawer using the existing explicit Files preference.
 * "open" includes users who chose a persistent Files dock in an older release.
 * Without a saved choice the new workspace starts with its drawer closed.
 */
export const FILES_DOCK_PREF_KEY = "galley.filesDock.explicit";

/** Read the explicit choice, or `null` when none has been recorded. */
export function readFilesDockPref(): boolean | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(FILES_DOCK_PREF_KEY);
    if (raw === "closed") return true;
    if (raw === "open") return false;
    return null;
  } catch {
    return null;
  }
}

/** Record an explicit open/closed choice (`closed === true` means closed). */
export function writeFilesDockPref(closed: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(FILES_DOCK_PREF_KEY, closed ? "closed" : "open");
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}
