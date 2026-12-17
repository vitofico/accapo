/** Read-only source checks. The browser remains the authority for PDF inspection and acceptance. */
import type { ToolSink } from "./catalog.js";
import { z } from "zod";
import {
  checkConstraints,
  countWords,
  crossFileRefDiagnostics,
  editorialMarkers,
  formatBibEntry,
  meaningChanges,
  parseBibliography,
  parseBibtex,
  PROJECT_TOOL_CAPS as caps,
  type ProjectTextFile,
} from "@galley/agent";
import { isReservedProjectPath, isSafeProjectPath } from "@galley/shared";
import {
  errorResult,
  withLiveness,
  type ReadBinding,
  type ToolResult,
} from "./read-tools.js";
import { utf8ByteLength } from "./surface.js";

type OnProject = (
  tool: string,
  project: string,
  run: (binding: ReadBinding) => ToolResult | Promise<ToolResult>,
) => Promise<ToolResult>;
const project = z.string().min(1).max(256);
const annotations = { readOnlyHint: true, openWorldHint: false };
const goals = z.object({
  minWords: z.number().int().positive().optional(),
  maxWords: z.number().int().positive().optional(),
  requiredSections: z
    .array(z.string().trim().min(1).max(100))
    .max(12)
    .optional(),
  forbiddenWords: z.array(z.string().trim().min(1).max(100)).max(12).optional(),
});
const maxFindings = 20;
const maxSourceBytes = 1024 * 1024;
const maxSourceFiles = 100;
const shorten = (s: string) => (s.length > 160 ? s.slice(0, 159) + "…" : s);

/** One bounded listing. Never inspect reserved files, guess between duplicates,
 * or allow a partial reference index to report missing citations as facts. */
function scan({ surface }: ReadBinding, bibliographyOnly: boolean) {
  const listing = surface.listFiles();
  if (!listing.ok) return listing;
  const files: ProjectTextFile[] = [];
  const sources: string[] = [];
  const reasons = new Set<string>();
  if (listing.truncated || listing.omitted) reasons.add("incomplete_file_list");
  let remaining = maxSourceBytes;
  let bibChars: number = caps.bibMaxSourceChars;
  let reads = 0;
  let referencesIncomplete = reasons.size > 0;
  const mainPath = surface.mainPath;
  const priority = (path: string) =>
    path === mainPath ? 0 : /\.(typ|bib)$/i.test(path) ? 1 : 2;
  const rows = [...listing.files];
  if (!bibliographyOnly) {
    // The main file can sort beyond even the first metadata page. A direct
    // surface read still enforces the byte cap and rejects ambiguous paths.
    if (
      listing.truncated &&
      mainPath &&
      !rows.some((row) => row.path === mainPath)
    )
      rows.push({
        path: mainPath,
        sizeBytes: 0,
        sizeExact: false,
        duplicate: false,
      });
    rows.sort((a, b) => priority(a.path) - priority(b.path));
  }
  for (const row of rows) {
    const { path } = row;
    const bib = /\.bib$/i.test(path);
    if (isReservedProjectPath(path) || (bibliographyOnly && !bib)) continue;
    const omit = (reason: string) => {
      reasons.add(reason);
      if (priority(path) < 2) referencesIncomplete = true;
    };
    if (!isSafeProjectPath(path) || row.duplicate) {
      omit("unsafe_or_duplicate_path");
      continue;
    }
    if (row.kind === "binary") {
      if (bib || /\.typ$/i.test(path)) omit("binary_source");
      continue;
    }
    if (bib && (sources.length >= caps.bibMaxFiles || !bibChars)) {
      omit("bibliography_limit");
      continue;
    }
    if (++reads > maxSourceFiles || row.sizeBytes > remaining) {
      omit("scan_limit");
      continue;
    }
    const result = surface.readFile(path);
    if (!result.ok || "kind" in result) {
      omit("unreadable_file");
      continue;
    }
    remaining -= row.sizeExact ? row.sizeBytes : utf8ByteLength(result.text);
    if (remaining < 0) {
      omit("scan_limit");
      break;
    }
    if (bib) {
      if (result.text.length > bibChars) omit("bibliography_limit");
      const source = result.text.slice(0, bibChars);
      sources.push(source);
      bibChars -= source.length;
    }
    if (!bibliographyOnly) files.push({ path, text: result.text });
  }
  return {
    ok: true as const,
    files,
    reasons,
    bibliographyFiles: sources.length,
    referencesIncomplete,
    // Display deduplication can hide literal keys or mint suffixes that do
    // not exist in source. Only raw BibTeX entries can resolve a citation.
    entries: bibliographyOnly
      ? parseBibliography(sources.join("\n"))
      : sources.flatMap((source) => parseBibtex(source)),
  };
}

function bibliography(binding: ReadBinding): ToolResult {
  const result = scan(binding, true);
  if (!result.ok)
    return errorResult("list_bibliography: cannot list project files");
  const { entries, reasons, bibliographyFiles } = result;
  const lines: string[] = [];
  let remaining: number = caps.resultMaxChars;
  for (const entry of entries.slice(0, caps.bibMaxEntries)) {
    const line = formatBibEntry(entry);
    remaining -= line.length + 1;
    if (remaining < 0) break;
    lines.push(line);
  }
  if (lines.length < entries.length) reasons.add("entry_limit");
  return withLiveness(binding, {
    format: "BibTeX",
    bibliographyFiles,
    parsedEntries: entries.length,
    entries: lines,
    truncated: reasons.size > 0,
    reasons: [...reasons],
  });
}

function checkSource(
  binding: ReadBinding,
  constraints: z.infer<typeof goals>,
): ToolResult {
  const result = scan(binding, false);
  if (!result.ok)
    return errorResult("check_document: cannot list project files");
  const { files, entries, reasons } = result;
  const mainPath = binding.surface.mainPath;
  const main = files.find((f) => f.path === mainPath);
  if (!main) reasons.add("missing_or_unreadable_main");
  const markers = [];
  let clipped = false;
  for (const file of files) {
    for (const marker of editorialMarkers(
      file.text,
      maxFindings + 1 - markers.length,
    )) {
      if (marker.text.length > 160) clipped = true;
      markers.push({
        path: file.path,
        line: marker.line,
        marker: shorten(marker.text),
      });
    }
    if (markers.length > maxFindings) break;
  }
  const sources = files.filter((f) => f === main || /\.typ$/i.test(f.path));
  const references =
    !main || result.referencesIncomplete
      ? null
      : crossFileRefDiagnostics(
          sources,
          entries.map((entry) => entry.key),
          maxFindings + 1,
        ).map((d) => {
          if (d.message.length > 160) clipped = true;
          return {
            path: d.path,
            line: d.span?.start.line,
            message: shorten(d.message),
          };
        });
  const violations = !main
    ? null
    : !Object.keys(constraints).length
      ? []
      : checkConstraints(main.text, {
          ...(constraints.minWords ? { minWords: constraints.minWords } : {}),
          ...(constraints.maxWords ? { maxWords: constraints.maxWords } : {}),
          requiredSections: constraints.requiredSections ?? [],
          forbiddenWords: constraints.forbiddenWords ?? [],
        });
  const truncated =
    clipped ||
    markers.length > maxFindings ||
    (references?.length ?? 0) > maxFindings;
  return withLiveness(binding, {
    target: "live_source",
    filesScanned: files.length,
    mainFile: main?.path ?? null,
    mainWords: main ? countWords(main.text) : null,
    violations,
    editorialMarkers: markers.slice(0, maxFindings),
    unresolvedReferences: references?.slice(0, maxFindings) ?? null,
    truncated,
    incomplete: reasons.size > 0,
    reasons: [...reasons],
    scope:
      "Advisory scan of the main file and one bounded listing. References use Typst labels and literal BibTeX keys, excluding YAML. A null reference list means incomplete coverage. Run compile and inspect the PDF separately.",
  });
}

/** Compare stored proposal text, never an inferred or partially applied live diff. */
function checkProposal(binding: ReadBinding, proposalId: string): ToolResult {
  const { surface } = binding;
  const single = surface.getProposal(proposalId);
  const multi = surface.getFileProposal(proposalId);
  const record = single ?? multi;
  if (!record || (single && multi) || record.status !== "pending")
    return errorResult(
      "check_document: expected one pending proposal. Check get_proposal.",
    );
  const ops =
    "ops" in record
      ? record.ops
      : [
          {
            kind: "edit",
            path: record.filePath,
            baseText: record.baseText,
            proposedText: record.proposedText,
          },
        ];
  const changes = [];
  let remaining = maxSourceBytes;
  let truncated = false;
  let skipped = 0;
  for (const op of ops) {
    if (op.kind !== "edit" || !isSafeProjectPath(op.path)) {
      skipped++;
      continue;
    }
    if (op.baseText.length + op.proposedText.length > remaining) {
      skipped++;
      continue;
    }
    const before = utf8ByteLength(op.baseText);
    const after = utf8ByteLength(op.proposedText);
    if (
      before + after > remaining ||
      Math.max(before, after) > surface.readLimits.maxFileBytes
    ) {
      skipped++;
      continue;
    }
    remaining -= before + after;
    for (const { kind, added, removed } of meaningChanges(
      op.baseText,
      op.proposedText,
    )) {
      if (changes.length >= maxFindings) {
        truncated = true;
        break;
      }
      const sample = (tokens: string[]) => {
        if (tokens.length > 5 || tokens.some((t) => t.length > 160))
          truncated = true;
        return tokens.slice(0, 5).map(shorten);
      };
      changes.push({
        path: op.path,
        kind,
        added: sample(added),
        removed: sample(removed),
      });
    }
  }
  return withLiveness(binding, {
    target: "pending_edit_diff",
    proposalId,
    changes,
    skipped,
    incomplete: skipped > 0,
    truncated,
    scope:
      "Stored text edits only. Compares token counts including attached numeric signs. Does not detect reordered values, check facts or compile.",
  });
}

export function registerDocumentTools(
  server: ToolSink,
  onProject: OnProject,
  options: { skipBibliography?: boolean } = {},
): void {
  if (!options.skipBibliography)
    server.registerTool(
      "list_bibliography",
      {
        title: "List bibliography entries",
        description:
          "List compact de-duplicated BibTeX citations from live .bib files. Display keys can be reassigned on collisions. Verify original keys before citing. Hayagriva YAML is excluded.",
        inputSchema: { project },
        annotations,
      },
      ({ project }) => onProject("list_bibliography", project, bibliography),
    );

  server.registerTool(
    "check_document",
    {
      title: "Check document source or review a pending edit",
      description:
        "Scan live text for editorial markers, unresolved Typst references, and optional main-file writing goals. Supply proposalId instead to compare numbers, references and wording in pending text edits. Does not compile.",
      inputSchema: {
        project,
        goals: goals.optional(),
        proposalId: z.string().min(1).max(256).optional(),
      },
      annotations,
    },
    ({ project, goals, proposalId }) =>
      onProject("check_document", project, (binding) => {
        if (proposalId && goals)
          return errorResult("check_document: goals apply only to live source");
        if (
          goals?.minWords &&
          goals.maxWords &&
          goals.minWords > goals.maxWords
        )
          return errorResult("check_document: minWords exceeds maxWords");
        return proposalId
          ? checkProposal(binding, proposalId)
          : checkSource(binding, goals ?? {});
      }),
  );
}
