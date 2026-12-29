import {
  buildLabelIndex,
  parseBibtex,
  type CitationEntry,
} from "@galley/agent";
import type { CollabProject } from "@galley/collab";
import type { Author } from "@galley/shared";
import { applyMinimalDiff } from "@galley/agent-apply";
import { linkedLibrary, type SourceFile } from "./writing-paths.js";
import { bibEntryText } from "./components/citation-library.js";
import type {
  DedupPreview,
  ResolvedCitation,
} from "./components/CitationPanel.js";
import type { EditorSessions } from "./editor-session.js";

export function bibliographyTarget(
  files: SourceFile[],
  main: string | null,
  choice: string,
) {
  const libraries = files.filter((f) => /\.bib$/i.test(f.path));
  const { paths, dynamic } = linkedLibrary(files, main);
  const literal =
    paths.length === 1 && !dynamic && /\.bib$/i.test(paths[0]!)
      ? paths[0]
      : undefined;
  const automatic = literal
    ? libraries.find((f) => f.path === literal)
    : !dynamic && !paths.length && libraries.length === 1
      ? libraries[0]
      : undefined;
  const target = choice
    ? libraries.find((f) => f.fileId === choice)
    : automatic;
  const path =
    target?.path ??
    (!choice
      ? (literal ??
        (!libraries.length && !dynamic && !paths.length ? "/refs.bib" : null))
      : null);
  return {
    libraries,
    target,
    path,
    dynamic,
    paths,
    declare:
      path && !dynamic && !paths.length
        ? "#bibliography(" + JSON.stringify(path) + ")"
        : "",
  };
}
function normalized(s?: string) {
  return s?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
}
function doi(s?: string) {
  return normalized(s).replace(
    /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/,
    "",
  );
}
export function matchWork(library: CitationEntry[], entry: CitationEntry) {
  const id = doi(entry.doi);
  const same = id ? library.find((e) => e.key && doi(e.doi) === id) : undefined;
  const similar =
    entry.title &&
    entry.year &&
    library.find(
      (e) =>
        !(id && doi(e.doi) && id !== doi(e.doi)) &&
        e.year === entry.year &&
        normalized(e.title) === normalized(entry.title),
    );
  return { same, similar };
}
/** The key a work gets in a library, and whether that key is free for it. */
export function placeWork(
  library: CitationEntry[],
  { key, entry }: ResolvedCitation,
): { key: string; state: "new" | "present" | "taken" } {
  const { same } = matchWork(library, entry);
  if (same) return { key: same.key, state: "present" };
  const holders = library.filter((e) => e.key === key);
  if (!holders.length) return { key, state: "new" };
  const other = holders.some(
    (e) =>
      e.title !== entry.title || e.year !== entry.year || e.doi !== entry.doi,
  );
  return { key, state: other ? "taken" : "present" };
}
/** Append entries to the library, or create it at `path`, as an undo step of its own. */
export function appendEntries(
  project: CollabProject,
  sessions: EditorSessions,
  library: SourceFile | undefined,
  path: string,
  rows: ResolvedCitation[],
  author: Author,
) {
  const entries = rows.map((row) => bibEntryText(row).trimEnd() + "\n");
  const added = entries.join("\n");
  if (!library) {
    project.create(path, added, author);
    return;
  }
  const text = project.fileText(library.fileId)!;
  const { undo } = sessions.get(text);
  undo.stopCapturing();
  project.doc.transact(() =>
    text.insert(text.length, (text.length ? "\n\n" : "") + added),
  );
  undo.stopCapturing();
}
/** Sort works by what adding them to a library would do. */
export function planImport(library: CitationEntry[], rows: ResolvedCitation[]) {
  const known = [...library];
  const plan = {
    new: [] as ResolvedCitation[],
    present: [] as ResolvedCitation[],
    taken: [] as ResolvedCitation[],
  };
  for (const row of rows) {
    const { state } = placeWork(known, row);
    plan[state].push(row);
    if (state === "new") known.push(row.entry);
  }
  return plan;
}
export function removedUses(files: SourceFile[], preview: DedupPreview) {
  const retained = new Set(parseBibtex(preview.text).map((e) => e.key));
  const removed = new Set(
    preview.groups
      .flatMap((g) => g.members.map((m) => m.key))
      .filter((k) => k && !retained.has(k)),
  );
  const uses: { fileId: string; path: string; offset: number; key: string }[] =
    [];
  for (const f of files.filter((f) => /\.typ$/i.test(f.path))) {
    for (const ref of buildLabelIndex(f.text).refs)
      if (removed.has(ref.name))
        uses.push({
          fileId: f.fileId,
          path: f.path,
          offset: ref.start,
          key: ref.name,
        });
    for (const m of f.text.matchAll(
      /<([^<>\n]+)>|\blabel\s*\(\s*"([^"]+)"\s*\)/g,
    )) {
      const key = m[1] ?? m[2]!;
      if (removed.has(key))
        uses.push({ fileId: f.fileId, path: f.path, offset: m.index!, key });
    }
  }
  return uses;
}
export function mergeReviewed(
  project: CollabProject,
  sessions: EditorSessions,
  base: SourceFile,
  preview: DedupPreview,
) {
  const live = project.getFile(base.fileId),
    text = project.fileText(base.fileId);
  if (
    !live ||
    live.deleted ||
    !text ||
    live.path !== base.path ||
    live.text !== base.text ||
    !preview.safe ||
    !preview.removed
  )
    return false;
  if (
    removedUses(
      project.snapshot().files.filter((f) => !f.deleted),
      preview,
    ).length
  )
    return false;
  const undo = sessions.get(text).undo;
  undo.stopCapturing();
  project.doc.transact(() => applyMinimalDiff(text, preview.text));
  undo.stopCapturing();
  return true;
}
