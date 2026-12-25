import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import type { EditorPrefs } from "./editor-prefs.js";

/**
 * Project prefs into CodeMirror extensions.
 *
 * Returns `[ lineWrap ? lineWrapping : [], theme(fontSize) ]`. At the defaults
 * this reproduces current rendering: no wrapping, and a font-size theme equal to
 * the stylesheet's 13.5px (so wiring it changes nothing visible).
 *
 * SELECTOR NOTE (#19.7 fix): the theme scopes the rule as `&.cm-editor` —
 * CodeMirror mounts its style modules BEFORE the document's stylesheets
 * (style-mod inserts at `head.firstChild`, deliberately, so page CSS can
 * override the library), and a bare `&` compiles to a single generated class
 * with the SAME (0,1,0) specificity as styles.css's `.cm-editor { font-size:
 * 13.5px }` — which therefore always won, silently masking the preference.
 * `&.cm-editor` compiles to `.ɵx.cm-editor` (0,2,0), so a chosen size actually
 * renders; at the 13.5px default both rules agree, byte-for-byte as before.
 */
export function editorPrefsExtensions(prefs: EditorPrefs): Extension {
  return [
    prefs.lineWrap ? EditorView.lineWrapping : [],
    EditorView.theme({
      "&.cm-editor": { fontSize: prefs.fontSize + "px" },
    }),
  ];
}
