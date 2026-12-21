/**
 * React hook over {@link EditorPrefs}: a `[prefs, setPrefs]` pair that is
 * persisted to `localStorage` on every change. Initialised from {@link loadEditorPreferenceState}
 * so a returning user gets their saved prefs, and a first-time user gets the
 * responsive defaults.
 */
import { useCallback, useState } from "react";
import { useResponsive } from "./use-responsive.js";
import {
  type EditorPrefs,
  loadEditorPreferenceState,
  savePrefs,
} from "./editor-prefs.js";

/**
 * Returns `[prefs, setPrefs]`. `setPrefs` accepts a partial patch (merged over
 * the current prefs) or a full updater function, and persists the result.
 */
export function useEditorPrefs(): [
  EditorPrefs,
  (patch: Partial<EditorPrefs> | ((prev: EditorPrefs) => EditorPrefs)) => void,
] {
  const { narrow } = useResponsive();
  const [stored, setStored] = useState(loadEditorPreferenceState);
  const prefs = stored.automaticWrap ? { ...stored.prefs, lineWrap: narrow } : stored.prefs;
  const setPrefs = useCallback(
    (patch: Partial<EditorPrefs> | ((prev: EditorPrefs) => EditorPrefs)) => {
      setStored(prev => {
        const current = prev.automaticWrap ? { ...prev.prefs, lineWrap: narrow } : prev.prefs;
        const next = typeof patch === "function" ? patch(current) : { ...current, ...patch };
        const automaticWrap = prev.automaticWrap && (typeof patch === "function"
          ? next.lineWrap === current.lineWrap : patch.lineWrap === undefined);
        savePrefs(next, automaticWrap);
        return { prefs: next, automaticWrap };
      });
    },
    [narrow],
  );

  return [prefs, setPrefs];
}
