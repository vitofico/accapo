import type { ToolSink } from "./catalog.js";
import { z } from "zod";
import { errorResult, withLiveness, type ReadBinding, type ToolResult } from "./read-tools.js";
import { READ_LIMITS } from "./surface.js";
import { passageEnd, semanticScores } from "./semantic-lsa.js";

const MAX_PASSAGES = 48;
const PASSAGE_CHARS = 1_200;
const WINDOW_CHARS = MAX_PASSAGES * PASSAGE_CHARS;
const MAX_FILES = 64;

interface Passage { path: string; start: number; text: string }

/** Preserve source offsets across pages, including long paragraphs. */
function search(binding: ReadBinding, query: string, limit: number, cursor: string): ToolResult {
  const [fileIndex = 0, charIndex = 0] = cursor.split(":").map(Number);
  const page = binding.surface.listFiles(fileIndex);
  if (!page.ok) return errorResult("semantic_search: file listing unavailable");
  const passages: Passage[] = [];
  let remaining = WINDOW_CHARS;
  let skipped = page.omitted;
  let filesRead = 0;
  let nextCursor = page.nextCursor ? page.nextCursor + ":0" : undefined;
  outer: for (const [index, file] of page.files.entries()) {
    // Files that are never read must not use up the window.
    if (file.kind === "binary" || !/\.(typ|md|txt)$/i.test(file.path) ||
        file.path.split("/").some(part => part.startsWith("."))) continue;
    if (filesRead === MAX_FILES || !remaining || passages.length === MAX_PASSAGES) {
      nextCursor = (fileIndex + index) + ":0";
      break;
    }
    if (file.duplicate || file.sizeBytes > binding.surface.readLimits.maxFileBytes) {
      skipped++;
      continue;
    }
    const read = binding.surface.readFile(file.path);
    if (!read.ok || "kind" in read) {
      skipped++;
      continue;
    }
    filesRead++;
    const source = read.text;
    let start = index === 0 ? charIndex : 0;
    if (start > source.length) return errorResult("semantic_search: stale cursor, restart the search");
    while (start < source.length) {
      if (!remaining || passages.length === MAX_PASSAGES) {
        nextCursor = (fileIndex + index) + ":" + start;
        break outer;
      }
      const slice = source.slice(start, start + Math.min(PASSAGE_CHARS, remaining));
      const boundary = /\n[ \t]*\n+|\n(?==+[ \t])/.exec(slice);
      let end = boundary
        ? start + boundary.index + boundary[0].length
        : passageEnd(source, start, start + slice.length);
      // Do not break an astral character at a window or passage boundary.
      if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1]!) &&
          /[\uDC00-\uDFFF]/.test(source[end]!)) end--;
      if (end === start) {
        nextCursor = (fileIndex + index) + ":" + start;
        break outer;
      }
      const text = source.slice(start, end);
      if (text.trim()) passages.push({ path: file.path, start, text });
      remaining -= end - start;
      start = end;
    }
  }
  const scores = semanticScores(query, passages.map(p => p.text));
  const ranked = passages.map((p, index) => ({ ...p, score: Number(scores[index]!.toFixed(5)) }))
    .filter(p => p.score > 0)
    .sort((a, b) => b.score - a.score);
  return withLiveness(binding, {
    method: "project_lsa_tfidf",
    passagesScanned: passages.length,
    skipped,
    incomplete: skipped > 0 || nextCursor !== undefined,
    nextCursor,
    matches: ranked.slice(0, limit),
    moreMatchesInWindow: ranked.length > limit,
  });
}

export function registerSemanticSearch(
  server: ToolSink,
  onProject: (tool: string, project: string, run: (binding: ReadBinding) => ToolResult | Promise<ToolResult>) => Promise<ToolResult>,
) {
  server.registerTool("semantic_search", {
    title: "Find related passages in one project",
    description:
      "Ranks visible .typ, .md and .txt passages using in-process latent semantic analysis and TF-IDF. " +
      "No external embedding calls, fees or saved index. Learns associations only within this window " +
      "(up to 48 passages). At least one query term must occur in the window. Scores are ranking hints " +
      "within a window. Only the top matches per window are available (default 5, maximum 8). " +
      "nextCursor advances to a new window. Each start is a UTF-16 file offset.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      project: z.string().min(1).max(256),
      query: z.string().trim().min(1).max(READ_LIMITS.maxQueryChars),
      limit: z.number().int().min(1).max(8).optional(),
      cursor: z.string().regex(/^(0|[1-9]\d{0,8}):(0|[1-9]\d{0,8})$/).optional()
        .describe("Use nextCursor to search the next window. Restart after project changes."),
    },
  }, ({ project, query, limit, cursor }) =>
    onProject("semantic_search", project, binding => search(binding, query, limit ?? 5, cursor ?? "0:0")));
}
