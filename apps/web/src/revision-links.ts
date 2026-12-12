import {
  isReservedProjectPath,
  isSafeProjectPath,
  type PreviewSourceMap,
  type VersionedFile,
} from "@galley/shared";
import {
  readWorkbench,
  WORKBENCH_PATH,
  type ReviewerItem,
} from "./document-workbench.js";

export interface Revision {
  name: string;
  files: VersionedFile[];
  map?: PreviewSourceMap;
}

export function sourceFiles(tree: VersionedFile[]) {
  const paths = new Set<string>();
  return tree
    .filter((f) => !isReservedProjectPath(f.path))
    .map((f) => {
      const path = f.path.startsWith("/") ? f.path : "/" + f.path;
      if (!isSafeProjectPath(path) || paths.has(path))
        throw new Error("Ambiguous version paths. Check the named version.");
      paths.add(path);
      return { path, text: f.text };
    });
}

function position(text: string, offset: number) {
  const before = text.slice(0, offset);
  return {
    line: before.split("\n").length,
    column: offset - 1 - before.lastIndexOf("\n"),
  };
}

function match(revision: Revision, quote: string) {
  if (!quote.trim()) return null;
  let found: VersionedFile | undefined;
  let offset = -1;
  for (const file of revision.files) {
    if (!file.path.toLowerCase().endsWith(".typ")) continue;
    const start = file.text.indexOf(quote);
    if (start < 0) continue;
    if (found || file.text.indexOf(quote, start + 1) >= 0) return "ambiguous";
    found = file;
    offset = start;
  }
  if (!found) return null;
  const { path, text } = found;
  const start = position(text, offset);
  const end = position(text, offset + quote.length);
  const before = (a: typeof start, b: typeof start) =>
    a.line < b.line || (a.line === b.line && a.column < b.column);
  const pages = new Set(
    revision.map?.entries
      .filter(
        (entry) =>
          entry.filePath === path &&
          before(start, entry.end) &&
          before(entry.start, end),
      )
      .map((entry) => entry.page + 1),
  );
  // Ordinal rather than title: a heading may itself contain unpublished text.
  const section = text.slice(0, offset).match(/^=+[ \t]+/gm)?.length ?? 0;
  const locator = [
    path,
    "line " + start.line + ", column " + (start.column + 1),
    section ? "source heading " + section : "before first heading",
    pages.size === 1 ? "page " + [...pages][0] : "page unavailable",
  ].join(" · ");
  return { locator, path, start, quote, section };
}

export function comparePassages(
  oldRevision: Revision,
  newRevision: Revision,
  passage: string,
  replacement: string,
) {
  const old = match(oldRevision, passage);
  if (!old || old === "ambiguous")
    return {
      state: old ? "Ambiguous original" : "Original not found",
      old: null,
      next: null,
    };
  const retained = match(newRevision, passage);
  const revised =
    replacement.trim() && replacement !== passage
      ? match(newRevision, replacement)
      : null;
  if (
    retained === "ambiguous" ||
    revised === "ambiguous" ||
    (retained && revised)
  )
    return { state: "Ambiguous revision", old, next: null };
  if (revised) return { state: "Revised", old, next: revised };
  if (!retained)
    return { state: "Deleted or rewritten · no exact match", old, next: null };
  const moved =
    retained.path !== old.path ||
    retained.section !== old.section ||
    retained.start.line !== old.start.line ||
    retained.start.column !== old.start.column;
  return { state: moved ? "Moved" : "Unchanged", old, next: retained };
}

export function revisionResponse(
  items: ReviewerItem[],
  original: Revision,
  updated: Revision,
  includeExcerpts: boolean,
) {
  function savedPassages(tree: VersionedFile[]) {
    const records = tree.filter(
      (f) => f.path === WORKBENCH_PATH || "/" + f.path === WORKBENCH_PATH,
    );
    if (records.length > 1)
      throw new Error("Duplicate review metadata in named version.");
    return new Map(
      records[0]
        ? readWorkbench(records[0].text).reviews.map((r) => [r.id, r.passage])
        : [],
    );
  }
  const earlier = savedPassages(original.files);
  const later = savedPassages(updated.files);
  const old = { ...original, files: sourceFiles(original.files) };
  const next = { ...updated, files: sourceFiles(updated.files) };
  return [
    "Response to reviewers",
    "Earlier version: " + old.name,
    "Later version: " + next.name,
    "Exact source matches only. Pages are estimates from local compilation. Check unresolved changes manually.",
    ...items.map((item, index) => {
      // Accepting a proposal replaces the live passage. Prefer the corresponding
      // saved passage, and never infer an old quote from a comment.
      const passage = earlier.get(item.id) ?? item.passage;
      const current = later.get(item.id);
      const replacement =
        current && current !== passage
          ? current
          : item.revision || item.passage;
      const result = comparePassages(old, next, passage, replacement);
      return [
        "\nResponse " + (index + 1) + " · " + result.state,
        "Earlier: " + (result.old?.locator ?? "Check manually"),
        "Later: " + (result.next?.locator ?? "Check manually"),
        ...(includeExcerpts && result.old && result.next
          ? ["− " + result.old.quote, "+ " + result.next.quote]
          : []),
        item.response,
      ].join("\n");
    }),
  ].join("\n");
}
