import * as Y from "yjs";
import {
  createThreadAnchored,
  resolveThreadRange,
  SINGLE_FILE_ID,
  type CollabProject,
  type ThreadView,
} from "@galley/collab";
import type { Author } from "@galley/shared";
import type { CommentSelection } from "./components/comment-create-tooltip.js";

/** Deleted Y.Text is retained for restore, so its anchors can still resolve. */
export function projectThreadRange(
  project: CollabProject,
  thread: ThreadView,
  liveIds?: ReadonlyMap<string, number>,
) {
  if (thread.fileId !== SINGLE_FILE_ID) {
    const live = liveIds
      ? liveIds.has(thread.fileId)
      : project.getFile(thread.fileId)?.deleted === false;
    if (!live) return null;
  }
  return resolveThreadRange(project, thread);
}

/** Offsets alone cannot prove both endpoints belong to the declared file.
 * Require that stronger check before moving or exporting a selection. */
export function verifiedThreadRange(
  project: CollabProject,
  thread: ThreadView,
) {
  const range = resolveThreadRange(project, thread);
  if (!range) return null;
  const text = project.fileText(thread.fileId);
  for (const encoded of [thread.anchorStart, thread.anchorEnd]) {
    const point = Y.createAbsolutePositionFromRelativePosition(
      Y.decodeRelativePosition(encoded),
      project.doc,
    );
    if (!text || point?.type !== text)
      throw new Error(
        "Invalid collaboration metadata. A comment points to a different file.",
      );
  }
  return range;
}

export function submitComment(
  project: CollabProject,
  draft: { fileId: string; selection: CommentSelection },
  body: string,
  author: Author,
  canMutate: boolean,
) {
  if (!canMutate || project.getFile(draft.fileId)?.deleted !== false)
    return false;
  const { anchorStart, anchorEnd, text } = draft.selection;
  createThreadAnchored(
    project,
    {
      fileId: draft.fileId,
      anchorStart,
      anchorEnd,
      anchorText: text,
      body,
    },
    author,
  );
  return true;
}
