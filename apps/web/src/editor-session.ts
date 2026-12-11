import * as Y from "yjs";

export interface EditorPosition {
  anchor: Y.RelativePosition;
  head: Y.RelativePosition;
  scrollTop: number;
  scrollLeft: number;
}
export interface EditorFileSession {
  undo: Y.UndoManager;
  position?: EditorPosition;
}

/** Project-session state, never persisted or shared with collaborators. */
export class EditorSessions {
  private files = new Map<Y.Text, EditorFileSession>();
  constructor(private readonly capacity = 32) {}

  get(text: Y.Text): EditorFileSession {
    let session = this.files.get(text);
    if (!session) session = { undo: new Y.UndoManager(text) };
    this.files.delete(text);
    this.files.set(text, session);
    while (this.files.size > this.capacity) {
      const oldest = this.files.keys().next().value as Y.Text;
      this.files.get(oldest)?.undo.destroy();
      this.files.delete(oldest);
    }
    return session;
  }

  prune(live: ReadonlySet<Y.Text>) {
    for (const [text, session] of this.files) {
      if (!live.has(text)) {
        session.undo.destroy();
        this.files.delete(text);
      }
    }
  }

  destroy() {
    for (const session of this.files.values()) session.undo.destroy();
    this.files.clear();
  }
}

export function relativePosition(
  text: Y.Text,
  offset: number,
): Y.RelativePosition {
  return Y.createRelativePositionFromTypeIndex(
    text,
    Math.max(0, Math.min(offset, text.length)),
  );
}

export function resolvePosition(
  text: Y.Text,
  position: Y.RelativePosition,
): number | null {
  if (!text.doc) return null;
  const resolved = Y.createAbsolutePositionFromRelativePosition(
    position,
    text.doc,
  );
  return resolved?.type === text ? Math.min(resolved.index, text.length) : null;
}
