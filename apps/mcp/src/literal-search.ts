import { searchProjectFiles, PROJECT_TOOL_CAPS as caps } from "@galley/agent";
import { isSafeProjectPath } from "@galley/shared";
import { z } from "zod";
import {
  cursorParam,
  errorResult,
  jsonResult,
  type ReadBinding,
} from "./read-tools.js";
import { utf8ByteLength } from "./surface.js";

export const literalSearchTool = {
  title: "Search project files",
  description:
    "Find literal text, case-insensitive, with surrounding whitespace trimmed. Returns line numbers and UTF-16 offsets. Follow nextCursor for more files. Matches per file are capped. Unopened paired projects require a browser read grant and return a text summary without paging.",
  inputSchema: {
    project: z.string().min(1).max(256),
    query: z.string().min(1).max(1000),
    cursor: cursorParam,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

export function literalSearch(
  binding: ReadBinding,
  query: string,
  cursor?: string,
) {
  if (!query.trim()) return errorResult("search_project: enter non-blank text");
  const offset = Number(cursor ?? 0);
  const page = binding.surface.listFiles(offset);
  if (!page.ok) return errorResult("search_project: file listing unavailable");
  const results = [];
  let budget = caps.resultMaxChars - 1024; // envelope, punctuation and liveness
  let scanned = 0;
  let remaining = 2 * 1024 * 1024;
  let skipped = page.omitted;
  let nextCursor = page.nextCursor;
  // Bound both input work and results. Advance by file, including skipped rows.
  for (const [i, row] of page.files.entries()) {
    if (results.length === caps.searchMaxFiles) {
      nextCursor = String(offset + i);
      break;
    }
    if (row.kind === "binary") continue;
    if (
      row.duplicate ||
      !isSafeProjectPath(row.path) ||
      row.sizeBytes > binding.surface.readLimits.maxFileBytes
    ) {
      skipped++;
      continue;
    }
    if (row.sizeBytes > remaining && scanned) {
      nextCursor = String(offset + i);
      break;
    }
    const read = binding.surface.readFile(row.path);
    if (!read.ok || "kind" in read) {
      skipped++;
      continue;
    }
    const bytes = row.sizeExact ? row.sizeBytes : utf8ByteLength(read.text);
    if (bytes > remaining) {
      if (scanned) {
        nextCursor = String(offset + i);
        break;
      }
      skipped++;
      continue;
    }
    remaining -= bytes;
    scanned++;
    const hit = searchProjectFiles(
      [{ fileId: row.path, path: row.path, text: read.text }],
      query,
      {
        maxMatchesPerFile: caps.searchMaxMatchesPerFile,
      },
    ).files[0];
    if (!hit) continue;
    const result = {
      path: hit.path,
      truncated: hit.truncated,
      matches: hit.matches.map(
        ({ line, from, columnStart, columnEnd, snippet }) => {
          const start = Math.max(0, columnStart - 64);
          const end = start + caps.searchSnippetMaxChars;
          return {
            line,
            from,
            to: from + columnEnd - columnStart,
            snippet: snippet.slice(start, end),
            clipped: start > 0 || end < snippet.length,
          };
        },
      ),
    };
    budget -= JSON.stringify(result).length + 4;
    if (budget < 0) {
      nextCursor = String(offset + i);
      scanned--;
      break;
    }
    results.push(result);
  }
  return jsonResult({
      files: results,
      scanned,
      skipped,
      nextCursor,
      incomplete:
        skipped > 0 || !!nextCursor || results.some((f) => f.truncated),
      liveness: binding.liveness?.(),
  });
}
