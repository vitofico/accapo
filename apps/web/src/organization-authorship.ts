import {
  CollabProject,
  registerAuthor,
  textAttributedRanges,
} from "@galley/collab";
import type { Author } from "@galley/shared";
import * as Y from "yjs";

export interface AuthorshipSpan {
  from: number;
  to: number;
  author: Author | undefined;
}

function identity(author: Author | undefined) {
  if (!author) return "unknown";
  return author.kind === "human"
    ? JSON.stringify(["human", author.userId, author.name])
    : JSON.stringify(["agent", author.runId]);
}

// Compare partitions independently of the original session boundaries. Sessions
// may differ for the same writer. Never rebind an existing Yjs client ID.
function differences(
  project: CollabProject,
  fileId: string,
  expected: readonly AuthorshipSpan[],
  visit: (span: AuthorshipSpan) => void,
) {
  const text = project.fileText(fileId);
  if (!text) throw new Error("Missing file while restoring authorship.");
  const current = textAttributedRanges(project, text);
  let cursor = 0;
  let index = 0;
  for (const { from, to, author } of expected) {
    if (
      from !== cursor ||
      !Number.isSafeInteger(to) ||
      to <= from ||
      to > text.length
    )
      throw new Error("Invalid authorship range.");
    while (cursor < to) {
      const actual = current[index];
      if (!actual || actual.from > cursor || actual.to <= cursor)
        throw new Error("Incomplete attribution in the workspace.");
      const end = Math.min(to, actual.to);
      if (identity(actual.author) !== identity(author))
        visit({ from: cursor, to: end, author });
      if (end === actual.to) index++;
      cursor = end;
    }
  }
  if (cursor !== text.length) throw new Error("Incomplete authorship map.");
}

/** Only for a scratch document or a fresh import. Each distinct writer gets a
 * transient peer (ADR-0012). Unknown contributions remain unattributed.
 * Group across files and skip retained items that already credit that writer. */
export async function restoreAuthorshipBatch(
  project: CollabProject,
  files: ReadonlyMap<string, readonly AuthorshipSpan[]>,
  guard?: () => void,
) {
  const groups = new Map<
    string,
    {
      author: Author | undefined;
      replacements: { fileId: string; at: number; value: string }[];
    }
  >();
  for (const [fileId, expected] of files) {
    const source = project.fileText(fileId)?.toString();
    if (source === undefined)
      throw new Error("Missing source for attribution.");
    differences(project, fileId, expected, ({ from, to, author }) => {
      const key = identity(author);
      let group = groups.get(key);
      if (!group) {
        group = { author, replacements: [] };
        groups.set(key, group);
      }
      group.replacements.push({
        fileId,
        at: from,
        value: source.slice(from, to),
      });
    });
  }
  if (!groups.size) return;
  // All replacements cover disjoint original items. Start each peer from the
  // same snapshot, so the cost of encoding history is paid only once.
  const baseline = project.encodeState();
  const vector = Y.encodeStateVector(project.doc);
  let nextYield = performance.now() + 12;
  for (const { author, replacements } of groups.values()) {
    if (performance.now() >= nextYield) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      nextYield = performance.now() + 12;
    }
    guard?.();
    const peer = new CollabProject();
    try {
      peer.applyUpdate(baseline);
      if (author) registerAuthor(peer, author);
      peer.doc.transact(() => {
        for (const { fileId, at, value } of replacements) {
          const text = peer.fileText(fileId)!;
          text.delete(at, value.length);
          text.insert(at, value);
        }
      });
      project.applyUpdate(Y.encodeStateAsUpdate(peer.doc, vector));
    } finally {
      peer.destroy();
    }
  }
  for (const [fileId, expected] of files)
    differences(project, fileId, expected, () => {
      throw new Error("Could not preserve authorship exactly.");
    });
}
