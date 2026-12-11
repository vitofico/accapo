/** Selection anchors follow Yjs edits; portable context is only an import fallback. */
import * as Y from "yjs";
import type { CollabProject } from "@galley/collab";
export interface WorkbenchAnchorRange {
  fileId: string;
  path: string;
  from: number;
  to: number;
  text: string;
}
interface Anchor {
  schema: "accapo.passage/v1";
  fileId: string;
  path: string;
  start: number[];
  end: number[];
  quote: string;
  before: string;
  after: string;
}
export function captureWorkbenchAnchor(
  project: CollabProject,
  fileId: string,
  from: number,
  to: number,
): string {
  const file = project.getFile(fileId),
    text = project.fileText(fileId);
  if (
    !file ||
    file.deleted ||
    !text ||
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    from >= to ||
    to > text.length
  )
    throw new Error("Select a current passage before attaching an anchor.");
  const source = text.toString();
  return JSON.stringify({
    schema: "accapo.passage/v1",
    fileId,
    path: file.path,
    start: Array.from(
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(text, from, 0),
      ),
    ),
    end: Array.from(
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(text, to, -1),
      ),
    ),
    quote: source.slice(from, to),
    before: source.slice(Math.max(0, from - 64), from),
    after: source.slice(to, to + 64),
  } satisfies Anchor);
}
export function resolveWorkbenchAnchor(
  project: CollabProject,
  encoded: string,
): WorkbenchAnchorRange | null {
  try {
    if (encoded.length > 64_000) return null;
    const value = JSON.parse(encoded) as Anchor;
    const bytes = (input: unknown): input is number[] =>
      Array.isArray(input) &&
      input.length <= 512 &&
      input.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255);
    if (
      value.schema !== "accapo.passage/v1" ||
      typeof value.fileId !== "string" ||
      typeof value.path !== "string" ||
      typeof value.quote !== "string" ||
      !value.quote ||
      typeof value.before !== "string" ||
      value.before.length > 64 ||
      typeof value.after !== "string" ||
      value.after.length > 64 ||
      !bytes(value.start) ||
      !bytes(value.end)
    )
      return null;
    const file = project.getFile(value.fileId);
    if (file) {
      if (file.deleted) return null;
      const text = project.fileText(value.fileId);
      const start = Y.createAbsolutePositionFromRelativePosition(
        Y.decodeRelativePosition(new Uint8Array(value.start)),
        project.doc,
      );
      const end = Y.createAbsolutePositionFromRelativePosition(
        Y.decodeRelativePosition(new Uint8Array(value.end)),
        project.doc,
      );
      if (
        !text ||
        start?.type !== text ||
        end?.type !== text ||
        start.index >= end.index ||
        text.toString().slice(start.index, end.index) !== value.quote
      )
        return null;
      return {
        fileId: file.fileId,
        path: file.path,
        from: start.index,
        to: end.index,
        text: value.quote,
      };
    }
    // New CRDT identities after a native import cannot decode old positions.
    // Only an exact, unique quote+context match may recover that association.
    const candidates = project
      .snapshot()
      .files.filter((entry) => !entry.deleted && entry.path === value.path);
    if (candidates.length !== 1) return null;
    const target = candidates[0]!;
    const context = value.before + value.quote + value.after;
    const index = target.text.indexOf(context);
    if (index < 0 || target.text.indexOf(context, index + 1) >= 0) return null;
    const from = index + value.before.length;
    return {
      fileId: target.fileId,
      path: target.path,
      from,
      to: from + value.quote.length,
      text: value.quote,
    };
  } catch {
    return null;
  }
}
