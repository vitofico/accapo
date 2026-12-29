import type { SubmissionProfile } from "@galley/shared";
import type { WorkbenchAnchorRange } from "./workbench-anchors.js";
import { validPortableWorkbench } from "@galley/collab";
/** Explicit, offline provenance. These records track human decisions, not truth. */
export const MAX_WORKBENCH_BYTES = 2_000_000;
export const MAX_SOURCE_VERSION = 500_000;
export const MAX_WORKBENCH_RECORDS = 100;
export const WORKBENCH_PATH = "/.galley/workbench.json";
export interface WorkbenchFile {
  fileId: string;
  path: string;
  text: string;
}
export interface Binding {
  id: string;
  name: string;
  sourcePath: string;
  sourceVersion: string;
  selector: string;
  value: string;
  targetPath: string;
  passage: string;
}
export interface Evidence {
  targetAnchor?: string;
  sourceAnchor?: string;
  id: string;
  targetPath: string;
  passage: string;
  sourcePath: string;
  sourceVersion: string;
  excerpt: string;
  reviewed: boolean;
}
export interface ReviewerItem {
  targetAnchor?: string;
  reviewer?: string;
  id: string;
  comment: string;
  targetPath: string;
  passage: string;
  revision: string;
  response: string;
  state: "open" | "addressed" | "declined";
}
export interface Workbench {
  version: 1;
  submissionProfile?: SubmissionProfile;
  bindings: Binding[];
  evidence: Evidence[];
  reviews: ReviewerItem[];
}
export function emptyWorkbench(): Workbench {
  return { version: 1, bindings: [], evidence: [], reviews: [] };
}
export function readWorkbench(text: string): Workbench {
  if (new TextEncoder().encode(text).byteLength > MAX_WORKBENCH_BYTES)
    throw new Error("Workbench exceeds the 2 MB metadata limit");
  const value: unknown = JSON.parse(text);
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1
  )
    throw new Error("Unsupported workbench version");
  const v = value as Workbench;
  for (const key of ["bindings", "evidence", "reviews"] as const)
    if (!Array.isArray(v[key])) throw new Error(`Invalid ${key}`);
  const strings = (row: unknown, fields: string[]) =>
    !!row &&
    typeof row === "object" &&
    fields.every(
      (key) => typeof (row as Record<string, unknown>)[key] === "string",
    );
  if (
    !v.bindings.every((r) =>
      strings(r, [
        "id",
        "name",
        "sourcePath",
        "sourceVersion",
        "selector",
        "value",
        "targetPath",
        "passage",
      ]),
    ) ||
    !v.evidence.every(
      (r) =>
        strings(r, [
          "id",
          "targetPath",
          "passage",
          "sourcePath",
          "sourceVersion",
          "excerpt",
        ]) && typeof r.reviewed === "boolean",
    ) ||
    !v.reviews.every(
      (r) =>
        strings(r, [
          "id",
          "comment",
          "targetPath",
          "passage",
          "revision",
          "response",
        ]) && ["open", "addressed", "declined"].includes(r.state),
    )
  )
    throw new Error("Invalid workbench records");
  if (
    v.bindings.length + v.evidence.length + v.reviews.length >
    MAX_WORKBENCH_RECORDS
  )
    throw new Error("Workbench is limited to 100 records");
  for (const record of [...v.bindings, ...v.evidence, ...v.reviews]) {
    for (const [key, value] of Object.entries(record)) {
      if (
        typeof value === "string" &&
        new TextEncoder().encode(value).byteLength >
          (key === "sourceVersion" ? MAX_SOURCE_VERSION : 64_000)
      )
        throw new Error("Workbench field exceeds its size limit");
    }
  }
  if (!validPortableWorkbench(text))
    throw new Error("Invalid or duplicate workbench records or fields");
  return v;
}
/** JSON uses a dot path (including array indices). CSV uses row.column, header row excluded. */
export function importedValue(
  text: string,
  path: string,
  selector: string,
): string {
  const parts = selector.split(".");
  if (path.toLowerCase().endsWith(".json")) {
    let value: unknown = JSON.parse(text);
    for (const part of parts) {
      if (!value || typeof value !== "object" || !Object.hasOwn(value, part))
        throw new Error("JSON value not found");
      value = (value as Record<string, unknown>)[part];
    }
    if (
      value === null ||
      !["string", "number", "boolean"].includes(typeof value)
    )
      throw new Error("Select a scalar JSON value");
    return String(value);
  }
  if (!path.toLowerCase().endsWith(".csv"))
    throw new Error("Choose a CSV or JSON project file");
  const rows = parseCsv(text);
  const row = Number(parts.shift());
  const column = parts.join(".");
  const index = rows[0]?.indexOf(column) ?? -1;
  if ((rows[0]?.filter((header) => header === column).length ?? 0) > 1)
    throw new Error("CSV header is ambiguous");
  if (
    !Number.isInteger(row) ||
    row < 1 ||
    index < 0 ||
    rows[row]?.[index] === undefined
  )
    throw new Error("CSV selector must be row.header, e.g. 1.revenue");
  return rows[row]![index]!;
}
export interface SourceValueChoice {
  selector: string;
  value: string;
  type: string;
}
/** Bounded preview; values retain exact source formatting and expert selectors. */
export function sourceValueChoices(
  text: string,
  path: string,
  limit = 200,
): SourceValueChoice[] {
  if (new TextEncoder().encode(text).byteLength > MAX_SOURCE_VERSION)
    throw new Error("Source exceeds the 500 KB preview limit.");
  const maximum = Math.max(1, Math.min(200, limit));
  const out: SourceValueChoice[] = [];
  if (path.toLowerCase().endsWith(".csv")) {
    const rows = parseCsv(text);
    const headers = rows[0] ?? [];
    for (let row = 1; row < rows.length && out.length < maximum; row++) {
      for (
        let column = 0;
        column < headers.length && out.length < maximum;
        column++
      ) {
        const header = headers[column]!;
        if (
          !header ||
          headers.filter((candidate) => candidate === header).length !== 1 ||
          rows[row]![column] === undefined
        )
          continue;
        out.push({
          selector: `${row}.${header}`,
          value: rows[row]![column]!,
          type: "CSV text",
        });
      }
    }
    return out;
  }
  if (!path.toLowerCase().endsWith(".json")) return out;
  const visit = (value: unknown, parts: string[], depth: number) => {
    if (out.length >= maximum || depth > 12) return;
    if (
      value !== null &&
      ["string", "number", "boolean"].includes(typeof value) &&
      parts.length
    ) {
      out.push({
        selector: parts.join("."),
        value: String(value),
        type: typeof value,
      });
      return;
    }
    if (value && typeof value === "object") {
      for (const key of Object.keys(value)) {
        if (out.length >= maximum) break;
        // The established precise selector syntax has no dot-key escaping.
        if (key.includes(".") || key === "") continue;
        visit(
          (value as Record<string, unknown>)[key],
          [...parts, key],
          depth + 1,
        );
      }
    }
  };
  visit(JSON.parse(text), [], 0);
  return out;
}

/** The separator of the first record: a comma where there is one, otherwise the
 * semicolon or tab that spreadsheets write where the comma is a decimal mark. */
function csvDelimiter(text: string): string {
  let quoted = false;
  const found = new Set<string>();
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "\n") break;
    else if (!quoted) found.add(c);
  }
  return [",", ";", "\t"].find((c) => found.has(c)) ?? ",";
}
export function parseCsv(text: string): string[][] {
  const delimiter = csvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === delimiter || c === "\n")) {
      row.push(field.replace(/\r$/, ""));
      field = "";
      if (c === "\n") {
        rows.push(row);
        row = [];
      }
    } else field += c;
  }
  if (quoted) throw new Error("Unterminated quoted CSV field");
  if (field || row.length) {
    row.push(field.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}
export function uniquePassage(text: string, passage: string): boolean {
  const i = text.indexOf(passage);
  return passage.length > 0 && i >= 0 && text.indexOf(passage, i + 1) < 0;
}
export function bindingStatus(
  binding: Binding,
  files: WorkbenchFile[],
): string {
  if (
    files.filter((f) => f.path === binding.sourcePath).length > 1 ||
    files.filter((f) => f.path === binding.targetPath).length > 1
  )
    return "File path ambiguous — relink";
  const source = files.find((f) => f.path === binding.sourcePath),
    target = files.find((f) => f.path === binding.targetPath);
  if (!source || !target) return "File unavailable";
  if (!uniquePassage(target.text, binding.passage))
    return "Passage changed or ambiguous — relink";
  if (source.text !== binding.sourceVersion)
    return "Source changed — prose may be stale; review refresh";
  return "Source version retained — linked passage unchanged";
}
export function evidenceStatus(
  item: Evidence,
  files: WorkbenchFile[],
  resolveAnchor?: (anchor: string) => WorkbenchAnchorRange | null,
): string {
  const targetRange =
    item.targetAnchor && resolveAnchor
      ? resolveAnchor(item.targetAnchor)
      : null;
  const sourceRange =
    item.sourceAnchor && resolveAnchor
      ? resolveAnchor(item.sourceAnchor)
      : null;
  if (item.targetAnchor && resolveAnchor && !targetRange)
    return "Claim passage changed — repair anchor";
  if (item.sourceAnchor && resolveAnchor && !sourceRange)
    return "Source passage changed — repair anchor";
  const sourceMatches = files.filter((file) =>
    sourceRange
      ? file.fileId === sourceRange.fileId
      : file.path === item.sourcePath,
  );
  const targetMatches = files.filter((file) =>
    targetRange
      ? file.fileId === targetRange.fileId
      : file.path === item.targetPath,
  );
  if (sourceMatches.length > 1 || targetMatches.length > 1)
    return "File path ambiguous — relink";
  const origin = sourceMatches[0],
    target = targetMatches[0];
  if (!origin) return "Source unavailable";
  if (!target || (!targetRange && !uniquePassage(target.text, item.passage)))
    return "Claim passage changed or ambiguous";
  if (origin.text !== item.sourceVersion && !sourceRange)
    return "Source changed";
  if (sourceRange && sourceRange.text !== item.excerpt)
    return "Source passage changed — repair anchor";
  if (origin.text !== item.sourceVersion)
    return item.reviewed ? "Reviewed selected excerpt; source changed outside selection" : "Linked excerpt unchanged; source changed outside selection";
  if (!item.excerpt) return "Source attached";
  return item.reviewed ? "Reviewed by you" : "Passage selected";
}

export function refreshedBinding(
  binding: Binding,
  files: WorkbenchFile[],
): { binding: Binding; search: string; replace: string } {
  if (
    files.filter((f) => f.path === binding.sourcePath).length !== 1 ||
    files.filter((f) => f.path === binding.targetPath).length !== 1
  )
    throw new Error("File path missing or ambiguous");
  const source = files.find((f) => f.path === binding.sourcePath),
    target = files.find((f) => f.path === binding.targetPath);
  if (!source || !target || !uniquePassage(target.text, binding.passage))
    throw new Error("Relink a unique current target passage before refreshing");
  if (!uniquePassage(binding.passage, binding.value))
    throw new Error(
      "The old value must occur exactly once in the linked passage",
    );
  const value = importedValue(source.text, source.path, binding.selector);
  const passage = binding.passage.replace(binding.value, () => value);
  return {
    binding: { ...binding, value, passage, sourceVersion: source.text },
    search: binding.passage,
    replace: passage,
  };
}
export function responseLetter(items: ReviewerItem[]): string {
  return [
    "# Response to reviewers",
    ...items.map(
      (r, i) =>
        `## ${r.reviewer ? `${r.reviewer} · ` : ""}Comment ${i + 1} (${r.state})\n\n${r.comment}\n\nLocation: ${r.targetPath}\nPassage: ${r.passage}\n\nResponse: ${r.response || "[Response pending]"}\n\nProposed revision: ${r.revision || "[No revision]"}`,
    ),
  ].join("\n\n");
}

/** Exact passage revisions treat imported/reviewer text literally, including dollar templates. */
export function replaceLinkedPassage(
  source: string,
  search: string,
  replacement: string,
): string {
  if (!uniquePassage(source, search))
    throw new Error(
      "Linked passage changed or ambiguous. Relink it before proposing.",
    );
  return source.replace(search, () => replacement);
}

export function reviewerCompleteness(items: readonly ReviewerItem[]): {
  complete: ReviewerItem[];
  unanswered: ReviewerItem[];
} {
  const seen = new Set<string>();
  const complete: ReviewerItem[] = [],
    unanswered: ReviewerItem[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    (item.state !== "open" && item.response.trim()
      ? complete
      : unanswered
    ).push(item);
  }
  return { complete, unanswered };
}
export function reviewerQueue(
  items: readonly ReviewerItem[],
  reviewer: string,
  filter: "all" | "unanswered" | "open" | "addressed" | "declined",
): ReviewerItem[] {
  const unanswered = new Set(
    reviewerCompleteness(items).unanswered.map((item) => item.id),
  );
  return items.filter(
    (item) =>
      (!reviewer || (item.reviewer ?? "Unassigned") === reviewer) &&
      (filter === "all" ||
        (filter === "unanswered"
          ? unanswered.has(item.id)
          : item.state === filter)),
  );
}
