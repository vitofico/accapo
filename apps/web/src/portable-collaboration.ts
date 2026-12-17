import { verifiedThreadRange } from "./comment-destination.js";
import {
  addMessage,
  createThread,
  getComments,
  getThreads,
  textAttributedRanges,
  type CollabProject,
  type ProjectSnapshot,
  type ThreadStatus,
} from "@galley/collab";
import type { Author } from "@galley/shared";
import * as Y from "yjs";
import { restoreAuthorshipBatch } from "./organization-authorship.js";

// No Yjs updates, client IDs, relative positions or shared maps cross this boundary.
// A span starts at the preceding end offset. Null means an unregistered writer.
type Span = [end: number, author: Author | null];
type PortableMessage = { body: string; createdAt: number; author: Author };
type PortableThread = {
  path: string;
  range: { from: number; to: number } | null;
  anchorText: string;
  status: ThreadStatus;
  createdAt: number;
  createdBy: Author;
  messages: PortableMessage[];
};
export interface PortableCollaboration {
  schema: "accapo.collaboration/v1";
  files: { path: string; spans: Span[] }[];
  threads: PortableThread[];
}

function requireValid(condition: unknown): asserts condition {
  if (!condition)
    throw new Error(
      "Invalid or oversized collaboration metadata. Use a source-only recovery copy.",
    );
}

function exact(value: unknown, keys: string[]) {
  requireValid(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((key) => Object.hasOwn(value, key)),
  );
}

function bounded(value: unknown, max: number) {
  requireValid(
    typeof value === "string" &&
      value.length <= max &&
      !/[\uD800-\uDFFF]/u.test(value),
  );
}

function timestamp(value: number) {
  requireValid(
    Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000,
  );
}

function boundary(text: string, offset: number) {
  requireValid(
    Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset <= text.length &&
      !(offset > 0 && (text.codePointAt(offset - 1) ?? 0) > 0xffff),
  );
}

type Source = { path: string; text: string };

/** Check the complete partition against the actual, reviewed native sources. */
export function validateCollaboration(
  input: unknown,
  files: readonly Source[],
): asserts input is PortableCollaboration {
  const value = input as PortableCollaboration;
  exact(value, ["schema", "files", "threads"]);
  requireValid(
    value.schema === "accapo.collaboration/v1" &&
      Array.isArray(value.files) &&
      value.files.length === files.length &&
      Array.isArray(value.threads) &&
      value.threads.length <= 1000,
  );
  const authors = new Set<string>();
  function author(a: Author) {
    if (a?.kind === "human") {
      exact(
        a,
        a.name === undefined ? ["kind", "userId"] : ["kind", "userId", "name"],
      );
      bounded(a.userId, 512);
      requireValid(a.userId.length > 0);
      if (a.name !== undefined) bounded(a.name, 512);
    } else {
      exact(a, ["kind", "runId"]);
      requireValid(a.kind === "agent");
      bounded(a.runId, 512);
      requireValid(a.runId.length > 0);
    }
    authors.add(JSON.stringify(a));
    requireValid(authors.size <= 64);
  }

  const sources = new Map(files.map((file) => [file.path, file.text]));
  const seen = new Set<string>();
  let spanCount = 0;
  for (const file of value.files) {
    exact(file, ["path", "spans"]);
    const text = sources.get(file.path);
    requireValid(
      text !== undefined && !seen.has(file.path) && Array.isArray(file.spans),
    );
    seen.add(file.path);
    spanCount += file.spans.length;
    requireValid(spanCount <= 50_000);
    let start = 0;
    for (const span of file.spans) {
      requireValid(Array.isArray(span) && span.length === 2);
      boundary(text, span[0]);
      requireValid(span[0] > start);
      if (span[1] !== null) author(span[1]);
      start = span[0];
    }
    requireValid(start === text.length);
  }

  let messageCount = 0;
  for (const thread of value.threads) {
    exact(thread, [
      "path",
      "range",
      "anchorText",
      "status",
      "createdAt",
      "createdBy",
      "messages",
    ]);
    const text = sources.get(thread.path);
    requireValid(
      text !== undefined &&
        (thread.status === "open" || thread.status === "resolved"),
    );
    timestamp(thread.createdAt);
    author(thread.createdBy);
    bounded(thread.anchorText, 65536);
    if (thread.range !== null) {
      exact(thread.range, ["from", "to"]);
      const { from, to } = thread.range;
      boundary(text, from);
      boundary(text, to);
      requireValid(to > from);
    }
    requireValid(Array.isArray(thread.messages) && thread.messages.length > 0);
    messageCount += thread.messages.length;
    requireValid(messageCount <= 10_000);
    for (const message of thread.messages) {
      exact(message, ["body", "createdAt", "author"]);
      bounded(message.body, 16384);
      timestamp(message.createdAt);
      author(message.author);
    }
  }
  requireValid(
    new TextEncoder().encode(JSON.stringify(value)).length <= 8 * 1024 * 1024,
  );
}

export function captureCollaboration(
  project: CollabProject,
  snapshot: ProjectSnapshot,
): PortableCollaboration {
  const live = snapshot.files.filter((file) => !file.deleted);
  const currentFiles = new Map(
    project
      .snapshot()
      .files.filter((file) => !file.deleted)
      .map((file) => [file.fileId, file]),
  );
  requireValid(currentFiles.size === live.length);
  const files = live.map((file) => {
    const text = project.fileText(file.fileId);
    const current = currentFiles.get(file.fileId);
    requireValid(
      text &&
        text.length === file.text.length &&
        current?.text === file.text &&
        current.path === file.path,
    );
    const spans: Span[] = [];
    for (const { to, author } of textAttributedRanges(project, text)) {
      const previous = spans.at(-1);
      if (
        previous &&
        JSON.stringify(previous[1]) === JSON.stringify(author ?? null)
      )
        previous[0] = to;
      else spans.push([to, author ?? null]);
    }
    return { path: file.path, spans };
  });
  const comments = getComments(project);
  requireValid(comments.size <= 1000);
  const threads = getThreads(project).map((thread) => {
    const path = currentFiles.get(thread.fileId)?.path;
    if (!path)
      throw new Error(
        "A comment belongs to a deleted or unavailable file. Use a source-only recovery copy.",
      );
    const raw = comments.get(thread.id)!;
    const messages = raw.get("messages");
    requireValid(raw.get("createdAt") === thread.createdAt);
    const range = verifiedThreadRange(project, thread);
    requireValid(
      messages instanceof Y.Array && messages.length === thread.messages.length,
    );
    messages.forEach((message, index) => {
      requireValid(
        message.get("createdAt") === thread.messages[index]!.createdAt,
      );
    });
    return {
      path,
      range,
      anchorText: thread.anchorText,
      status: thread.status,
      createdAt: thread.createdAt,
      createdBy: thread.createdBy,
      messages: thread.messages.map(({ body, createdAt, author }) => ({
        body,
        createdAt,
        author,
      })),
    };
  });
  requireValid(threads.length === comments.size);
  const result = { schema: "accapo.collaboration/v1", files, threads } as const;
  validateCollaboration(result, live);
  // Import mints fresh IDs. Make ties between simultaneous threads independent of ID.
  const keys = new Map(
    threads.map((thread) => [thread, JSON.stringify(thread)]),
  );
  threads.sort(
    (a, b) =>
      a.createdAt - b.createdAt ||
      (keys.get(a)! < keys.get(b)! ? -1 : keys.get(a)! > keys.get(b)! ? 1 : 0),
  );
  return result;
}

/** Only for a freshly seeded import. Rebuild authors before anchoring comments. */
export async function restoreCollaboration(
  project: CollabProject,
  value: PortableCollaboration,
  signal?: AbortSignal,
) {
  const files = project.snapshot().files.filter((file) => !file.deleted);
  validateCollaboration(value, files);
  const ids = new Map(files.map((file) => [file.path, file.fileId]));
  await restoreAuthorshipBatch(
    project,
    new Map(
      value.files.map((file) => [
        ids.get(file.path)!,
        file.spans.map(([to, author], i) => ({
          from: file.spans[i - 1]?.[0] ?? 0,
          to,
          author: author ?? undefined,
        })),
      ]),
    ),
    () => signal?.throwIfAborted(),
  );

  project.doc.transact(() => {
    for (const thread of value.threads) {
      const fileId = ids.get(thread.path)!;
      const first = thread.messages[0]!;
      const id = createThread(
        project,
        {
          fileId,
          ytext: project.fileText(fileId)!,
          // A collapsed pair stays orphaned through subsequent text edits.
          from: thread.range?.from ?? 0,
          to: thread.range?.to ?? 0,
          body: first.body,
          anchorText: thread.anchorText,
        },
        first.author,
      );
      for (const reply of thread.messages.slice(1))
        addMessage(project, id, reply.body, reply.author);
      // The public constructors mint local IDs and parse mentions. Restore
      // historical fields they normally derive from the current writer/clock.
      const raw = getComments(project).get(id)!;
      raw.set("createdBy", thread.createdBy);
      raw.set("createdAt", thread.createdAt);
      raw.set("status", thread.status);
      const messages = raw.get("messages") as Y.Array<Y.Map<unknown>>;
      messages.forEach((message, index) =>
        message.set("createdAt", thread.messages[index]!.createdAt),
      );
    }
  });
}
