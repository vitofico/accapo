import * as Y from "yjs";
import type { FileReplacePlan, ReplaceChange } from "./project-replace.js";

export interface ReplaceUndo {
  changeCount: number;
  fileCount: number;
  resolve(): ReplaceChange[] | null;
}

/** Capture after the transaction. Relative endpoints move with unrelated edits.
 * A removed file, missing anchor or changed replacement blocks the entire undo. */
export function captureReplaceUndo(
  plans: readonly FileReplacePlan[],
  replacement: string,
  read: (id: string) => Y.Text | undefined | null,
): ReplaceUndo {
  const anchors = plans.map(({ fileId, spans, prevText }) => {
    const text = read(fileId)!;
    let delta = 0;
    const edits = spans.map(({ from, to }) => {
      const start = from + delta;
      delta += replacement.length - (to - from);
      return {
        start: Y.createRelativePositionFromTypeIndex(text, start, 0),
        end: Y.createRelativePositionFromTypeIndex(
          text,
          start + replacement.length,
          -1,
        ),
        original: prevText.slice(from, to),
      };
    });
    return { fileId, text, edits };
  });
  return {
    fileCount: plans.length,
    changeCount: anchors.reduce((n, a) => n + a.edits.length, 0),
    resolve() {
      const changes: ReplaceChange[] = [];
      for (const { fileId, text, edits } of anchors) {
        if (!text.doc || read(fileId) !== text) return null;
        const beforeText = text.toString();
        let cursor = 0;
        const pieces: string[] = [];
        for (const edit of edits) {
          const from = Y.createAbsolutePositionFromRelativePosition(
            edit.start,
            text.doc,
          );
          const to = Y.createAbsolutePositionFromRelativePosition(
            edit.end,
            text.doc,
          );
          if (
            from?.type !== text ||
            to?.type !== text ||
            from.index < cursor ||
            to.index < from.index ||
            beforeText.slice(from.index, to.index) !== replacement
          )
            return null;
          pieces.push(beforeText.slice(cursor, from.index), edit.original);
          cursor = to.index;
        }
        changes.push({
          fileId,
          beforeText,
          nextText: pieces.join("") + beforeText.slice(cursor),
        });
      }
      return changes;
    },
  };
}
