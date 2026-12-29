/**
 * CodeMirror counts any line break as one character, while the collaboration
 * binding applies the same offsets to the raw shared text. With Windows line
 * endings each edit would land one character too early for every line above it.
 */
import { normalizeNewlines } from "@galley/agent";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type * as Y from "yjs";

/** Split lines at "\n" only, so offsets match the shared text whatever it holds. */
export const sharedTextOffsets: Extension = [
  EditorState.lineSeparator.of("\n"),
  EditorView.clipboardInputFilter.of(normalizeNewlines),
];

/**
 * Change CRLF and lone CR to LF. Only the breaks change, so comments and
 * authorship keep their places. The origin keeps this out of the undo history.
 */
export function convertLineEndings(ytext: Y.Text): void {
  const breaks = [...ytext.toString().matchAll(/\r\n?/g)].reverse();
  if (breaks.length === 0) return;
  ytext.doc!.transact(() => {
    for (const { index, 0: found } of breaks) {
      ytext.delete(index, 1);
      if (found === "\r") ytext.insert(index, "\n");
    }
  }, "line-endings");
}
