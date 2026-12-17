import { verifiedThreadRange } from "./comment-destination.js";
import type { OrganizationSourceSpan } from "@galley/agent";
import type { FileProposalPlan } from "@galley/agent-apply";
import {
  encodeAnchor,
  getComments,
  getThreads,
  registerAuthor,
  type ThreadView,
  textAttributedRanges,
  type CollabProject,
  type ProjectSnapshot,
} from "@galley/collab";
import type { Author } from "@galley/shared";
import {
  restoreAuthorshipBatch,
  type AuthorshipSpan,
} from "./organization-authorship.js";

// Only splice gaps in the retained source. Keeping the original Y.Text items
// between separate repairs preserves their identities and relative positions.
function spliceGaps(
  text: import("yjs").Text,
  source: string,
  spans: OrganizationSourceSpan[],
  reverse: boolean,
) {
  let end = text.length;
  let nextEnd = source.length;
  for (let i = spans.length - 1; i >= -1; i--) {
    const span = spans[i];
    const start = span ? (reverse ? span.offset : span.start) : 0;
    const next = span ? (reverse ? span.start : span.offset) : 0;
    const length = span ? span.end - span.start : 0;
    if (end > start + length) text.delete(start + length, end - start - length);
    if (nextEnd > next + length)
      text.insert(start + length, source.slice(next + length, nextEnd));
    end = start;
    nextEnd = next;
  }
  if (text.toString() !== source)
    throw new Error("The edited source differs from the verified plan.");
}

export function organizationCollaboration(
  scratch: CollabProject,
  snapshot: ProjectSnapshot,
  spans: OrganizationSourceSpan[],
  forward: FileProposalPlan,
  agent: Author,
  guard: () => void,
) {
  const originals = new Map(
    snapshot.files
      .filter((file) => !file.deleted)
      .map((file) => [file.fileId, file]),
  );
  const moved = new Map(
    forward.renames.map((move) => [move.fileId, move.newPath]),
  );
  const retained = new Map<string, OrganizationSourceSpan[]>();
  const authors = new Map<string, AuthorshipSpan[]>();
  const fragments = new Map<string, AuthorshipSpan[]>();
  const bySource = new Map<string, OrganizationSourceSpan[]>();
  for (const span of spans) {
    const list = bySource.get(span.from) ?? [];
    list.push(span);
    bySource.set(span.from, list);
  }
  for (const { fileId } of forward.edits) {
    const file = originals.get(fileId)!;
    const path = moved.get(fileId) ?? file.path;
    const source = bySource.get(file.path) ?? [];
    retained.set(
      fileId,
      source.filter((span) => span.to === path),
    );
    const ranges = textAttributedRanges(scratch, scratch.fileText(fileId)!);
    authors.set(fileId, ranges);
    let i = 0;
    for (const span of source) {
      const parts = fragments.get(span.to) ?? [];
      while (i < ranges.length && ranges[i]!.to <= span.start) i++;
      for (let j = i; j < ranges.length && ranges[j]!.from < span.end; j++) {
        const range = ranges[j]!;
        parts.push({
          from: Math.max(range.from, span.start) - span.start + span.offset,
          to: Math.min(range.to, span.end) - span.start + span.offset,
          author: range.author,
        });
      }
      fragments.set(span.to, parts);
    }
  }

  // Map the actual resolved selection, never search by quote. Two identical
  // sentences in separate chapters must keep their own discussions.
  const anchors = getThreads(scratch).flatMap((thread) => {
    const file = originals.get(thread.fileId);
    if (!file) return [];
    const range = verifiedThreadRange(scratch, thread);
    if (!range || !authors.has(file.fileId)) return [];
    const span = bySource
      .get(file.path)
      ?.find((part) => part.start <= range.from && range.to <= part.end);
    if (!span)
      throw new Error(
        `A comment in ${file.path} crosses a section boundary or a rewritten reference. Exclude that change to keep its selection intact.`,
      );
    const offset = span.offset - span.start;
    return [
      {
        id: thread.id,
        quote: file.text.slice(range.from, range.to),
        before: { path: file.path, ...range },
        after: {
          path: span.to,
          from: range.from + offset,
          to: range.to + offset,
        },
      },
    ];
  });

  // This is a new, private peer. Its only insertions are generated syntax
  // or temporary copies, whose authorship is restored before publication.
  registerAuthor(scratch, agent);
  return async function apply(plan: FileProposalPlan, reverse: boolean) {
    scratch.doc.transact(() => {
      for (const { path, text } of plan.creates)
        scratch.create(path, text, agent);
      for (const { fileId, source } of plan.edits)
        spliceGaps(
          scratch.fileText(fileId)!,
          source,
          retained.get(fileId)!,
          reverse,
        );
      for (const move of plan.renames) {
        if (move.binary) scratch.renameBinary(move.fileId, move.newPath, agent);
        else scratch.rename(move.fileId, move.newPath, agent);
      }
      for (const file of plan.deletes) scratch.delete(file.fileId, agent);
    });
    const files = new Map(
      scratch
        .snapshot()
        .files.filter((file) => !file.deleted)
        .map((file) => [file.path, file]),
    );
    if (reverse) await restoreAuthorshipBatch(scratch, authors, guard);
    else {
      const expected = new Map<string, AuthorshipSpan[]>();
      const changed = new Set([
        ...plan.edits.map((edit) => edit.fileId),
        ...plan.creates.map((create) => files.get(create.path)!.fileId),
      ]);
      for (const file of files.values()) {
        if (!changed.has(file.fileId)) continue;
        const desired: AuthorshipSpan[] = [];
        let cursor = 0;
        for (const part of fragments.get(file.path) ?? []) {
          if (cursor < part.from)
            desired.push({ from: cursor, to: part.from, author: agent });
          desired.push(part);
          cursor = part.to;
        }
        if (cursor < file.text.length)
          desired.push({ from: cursor, to: file.text.length, author: agent });
        expected.set(file.fileId, desired);
      }
      await restoreAuthorshipBatch(scratch, expected, guard);
    }
    if (!anchors.length) return;
    const threads = getComments(scratch);
    const matches = (
      thread: ThreadView,
      fileId: string,
      from: number,
      to: number,
    ) => {
      const range = verifiedThreadRange(scratch, thread);
      return (
        thread.fileId === fileId && range?.from === from && range.to === to
      );
    };
    const current = new Map(
      getThreads(scratch).map((thread) => [thread.id, thread]),
    );
    for (const anchor of anchors) {
      const { path, from, to } = reverse ? anchor.before : anchor.after;
      const file = files.get(path);
      if (!file || file.text.slice(from, to) !== anchor.quote)
        throw new Error("A comment would lose its selected text.");
      if (matches(current.get(anchor.id)!, file.fileId, from, to)) continue;
      const thread = threads.get(anchor.id)!;
      const text = scratch.fileText(file.fileId)!;
      thread.set("fileId", file.fileId);
      thread.set("anchorStart", encodeAnchor(text, from));
      thread.set("anchorEnd", encodeAnchor(text, to));
    }
    const checked = new Map(
      getThreads(scratch).map((thread) => [thread.id, thread]),
    );
    for (const anchor of anchors) {
      const { path, from, to } = reverse ? anchor.before : anchor.after;
      if (!matches(checked.get(anchor.id)!, files.get(path)!.fileId, from, to))
        throw new Error("Could not verify the new comment location.");
    }
  };
}
