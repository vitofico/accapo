import type { PreviewSourceMap, PreviewRect } from "@galley/shared";
import { parseHeadings, type Heading } from "./doc-stats.js";
export interface OutlineFile {
  fileId: string;
  path: string;
  text: string;
}
export interface DocumentHeading extends Heading {
  fileId: string;
  path: string;
  page?: number;
  rect?: PreviewRect;
}
/** Mapped source outline, not Typst's evaluated semantic outline. */
export function documentHeadings(
  files: OutlineFile[],
  map?: PreviewSourceMap,
): DocumentHeading[] {
  const headings = files.flatMap((file) =>
    parseHeadings(file.text).flatMap((heading) => {
      const entry = map?.entries.find(
        (entry) =>
          entry.filePath === file.path && entry.start.line === heading.line,
      );
      if (map && !entry) return [];
      return [
        {
          ...heading,
          fileId: file.fileId,
          path: file.path,
          ...(entry ? { page: entry.page, rect: entry.rect } : {}),
        },
      ];
    }),
  );
  return map
    ? headings.sort(
        (a, b) =>
          a.page! - b.page! || a.rect!.y - b.rect!.y || a.rect!.x - b.rect!.x,
      )
    : headings;
}

export interface EvaluatedHeading {
  title: string;
  level: number;
  page?: number;
  rect?: PreviewRect;
  source?: { fileId: string; path: string; offset: number };
}
/** Evaluated headings are authoritative content; text-run/source-map locations
 * remain optional and are omitted when matching is ambiguous. */
export function evaluatedHeadings(
  map: PreviewSourceMap,
  runs: { text: string; page: number; rect: PreviewRect }[],
  files: OutlineFile[],
): EvaluatedHeading[] {
  const compact = (value: string) => value.replace(/\s+/gu, "");
  const documentHeadings = map.document?.headings ?? [];
  if (!documentHeadings.length) return [];
  // Source headings by compacted title, parsed once for the whole document.
  const literals = new Map<string, { file: OutlineFile; candidate: Heading }[]>();
  for (const file of files)
    for (const candidate of parseHeadings(file.text)) {
      const title = compact(candidate.title.replace(/[*_`]/g, ""));
      const same = literals.get(title);
      if (same) same.push({ file, candidate });
      else literals.set(title, [{ file, candidate }]);
    }
  const linesOf = new Map<OutlineFile, string[]>();
  return documentHeadings.map((heading) => {
    const text = compact(heading.text);
    const matches: typeof runs = [];
    for (let start = 0; start < runs.length; start++) {
      const first = runs[start]!;
      let joined = "";
      let right = first.rect.x;
      for (let end = start; end < Math.min(runs.length, start + 30); end++) {
        const run = runs[end]!;
        if (run.page !== first.page || Math.abs(run.rect.y - first.rect.y) > 3)
          break;
        joined += compact(run.text);
        right = Math.max(right, run.rect.x + run.rect.width);
        if (joined === text) {
          matches.push({
            ...first,
            text: heading.text,
            rect: { ...first.rect, width: right - first.rect.x },
          });
          break;
        }
        if (!text.startsWith(joined)) break;
      }
    }
    // A literal source heading can disambiguate its real occurrence from a
    // generated table-of-contents copy through the existing source map.
    const literal = literals.get(text);
    const literalMatch = literal?.length === 1 ? literal[0] : undefined;
    const mapped = literalMatch
      ? map.entries.find(
          (entry) =>
            entry.filePath === literalMatch.file.path &&
            entry.start.line === literalMatch.candidate.line,
        )
      : undefined;
    const mappedRun = mapped
      ? matches.find(
          (run) =>
            run.page === mapped.page &&
            Math.abs(run.rect.y - mapped.rect.y) < 3 &&
            Math.abs(run.rect.x - mapped.rect.x) < 3,
        )
      : undefined;
    const run = matches.length === 1 ? matches[0] : mappedRun;
    const entry = run
      ? map.entries.find(
          (entry) =>
            entry.page === run.page &&
            Math.abs(entry.rect.x - run.rect.x) < 2 &&
            Math.abs(entry.rect.y - run.rect.y) < 2,
        )
      : undefined;
    const file = entry?.filePath
      ? files.find((file) => file.path === entry.filePath)
      : literalMatch?.file;
    let offset = 0;
    if (file && entry) {
      let lines = linesOf.get(file);
      if (!lines) linesOf.set(file, (lines = file.text.split("\n")));
      offset =
        lines
          .slice(0, entry.start.line - 1)
          .reduce((sum, line) => sum + line.length + 1, 0) + entry.start.column;
    } else if (literalMatch) offset = literalMatch.candidate.offset;
    return {
      title: heading.text,
      level: heading.level,
      ...(run ? { page: run.page, rect: run.rect } : {}),
      ...(file
        ? { source: { fileId: file.fileId, path: file.path, offset } }
        : {}),
    };
  });
}
