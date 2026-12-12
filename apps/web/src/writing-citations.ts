import {
  buildLabelIndex,
  parseBibtex,
  type CitationEntry,
} from "@galley/agent";
import type { CollabProject } from "@galley/collab";
import { applyMinimalDiff } from "@galley/agent-apply";
import { linkedLibrary, type SourceFile } from "./writing-paths.js";
import type { DedupPreview } from "./components/CitationPanel.js";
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
