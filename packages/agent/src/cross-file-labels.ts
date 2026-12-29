/**
 * Roadmap #13 slice 3 — cross-file label index: the PURE, offline,
 * framework-free composition core for multi-file projects.
 *
 * Typst resolves a `@ref` against any `<label>` visible in the COMPILED PROJECT,
 * not just the file the ref appears in, so this module composes the label union
 * across ALL project files, then scans each file's refs against that union.
 * `@` also marks a citation, so names among the caller's citation keys resolve
 * too.
 *
 * Findings are PATH-QUALIFIED: every emitted `Diagnostic` carries the `path` of
 * the file it belongs to, and its `span` offsets index into THAT file's text
 * (`end` exclusive, UTF-16 code units), so callers can map findings back to the
 * right editor buffer.
 *
 * No React, no DOM, no CodeMirror, no I/O — deterministic functions over text.
 */
import type { Diagnostic, SourcePosition } from "@galley/shared";
import { buildLabelIndex, findBrokenRefs, labelNames } from "./labels.js";
import { lineCursor } from "./line-cursor.js";
import { stripTypstComments } from "./typst-comments.js";

/** One in-project text file: its project path and its full source text. */
export interface ProjectTextFile {
  path: string;
  text: string;
}

function indexFile(file: ProjectTextFile) {
  return buildLabelIndex(stripTypstComments(file.text, true));
}

/**
 * The UNION of every `<label>` name defined across all project files.
 *
 * `files` is consumed as a general `Iterable<ProjectTextFile>` (array, Set, or
 * generator), read once and never mutated. Names are deduped via the returned
 * `Set`.
 */
export function allProjectLabelNames(
  files: Iterable<ProjectTextFile>,
): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    // Strip comments/raw first (#20.2): a `<label>` inside a comment is text,
    // not a definition, and must not enter the project-wide union.
    for (const name of labelNames(indexFile(file))) {
      names.add(name);
    }
  }
  return names;
}

/**
 * Project-aware broken cross-reference diagnostics.
 *
 * For EACH file, flag a `@ref` whose name is NOT in the project-wide label
 * union AND NOT a citation key. Crucially, a `@ref` that resolves to a `<label>`
 * defined in ANY file (not just its own) is NOT flagged — this is the cross-file
 * bug that the single-file scan cannot fix. Each finding is `severity:"warning"`,
 * carries the offending file's `path`, and spans the ref token within THAT
 * file's text. Refs are reported in document order, file by file.
 *
 * Both `files` and `citeKeys` are consumed as general iterables (array, Set, or
 * generator); each is read once and never mutated. NOTE: `files` must be
 * materialized because the union requires a full pass before per-file scanning.
 */
export function crossFileRefDiagnostics(
  files: Iterable<ProjectTextFile>,
  citeKeys: Iterable<string>,
  limit = Infinity,
): Diagnostic[] {
  const projectFiles = Array.from(files, file => ({ file, index: indexFile(file) }));
  const labelUnion = new Set<string>();
  for (const { index } of projectFiles) {
    for (const name of labelNames(index)) labelUnion.add(name);
  }
  const cites = new Set(citeKeys);

  const diagnostics: Diagnostic[] = [];
  for (const { file, index } of projectFiles) {
    // Refs come in document order, so one pass over the file locates them all.
    const locate = lineCursor(file.text);
    const position = (offset: number): SourcePosition => {
      const { number, start } = locate(offset);
      return { line: number, column: offset - start + 1 };
    };
    // Start from the file-local broken refs, then resolve each against the
    // cross-file union and the cite keys (the local index already excluded refs
    // that match a same-file label, so we only need the extra resolution here).
    for (const ref of findBrokenRefs(index)) {
      if (labelUnion.has(ref.name)) continue; // resolves to a label in some file
      if (cites.has(ref.name)) continue; // a citation, not a broken cross-reference
      if (diagnostics.length >= limit) return diagnostics;
      diagnostics.push({
        severity: "warning",
        message: `unknown reference @${ref.name}`,
        span: {
          offset: ref.start,
          endOffset: ref.end,
          start: position(ref.start),
          end: position(ref.end),
        },
        hints: [
          `define a label <${ref.name}> somewhere in this project, or add "${ref.name}" to the bibliography`,
        ],
        path: file.path,
      });
    }
  }

  return diagnostics;
}
