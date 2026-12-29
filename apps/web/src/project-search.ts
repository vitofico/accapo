// The editor, replacement planner and MCP use the same Unicode offsets.
export {
  searchProjectFiles, foldedMatchEnd,
  type SearchFileResult, type SearchInputFile, type SearchMatch, type SearchOptions, type SearchResult,
} from "@galley/agent";

/** The search dock shows about 30 characters: leave most of them to the match. */
const BEFORE_MATCH = 16;
const AFTER_MATCH = 160;

/**
 * Split a result line around its [start,end) match. A paragraph is often one long
 * line, so the text before the match is cut to its last few words: the row then
 * shows the match and not only the start of the paragraph.
 */
export function splitSnippet(
  snippet: string,
  start: number,
  end: number,
): { before: string; hit: string; after: string } {
  let before = snippet.slice(0, start);
  if (before.length > BEFORE_MATCH) {
    const tail = before.slice(-BEFORE_MATCH);
    const word = tail.search(/\s\S/);
    before = `…${word < 0 ? wholeCharacters(tail) : tail.slice(word + 1)}`;
  }
  const after = snippet.slice(end);
  return {
    before,
    hit: snippet.slice(start, end),
    after:
      after.length > AFTER_MATCH
        ? `${wholeCharacters(after.slice(0, AFTER_MATCH))}…`
        : after,
  };
}

/** Drop the half of a surrogate pair that a cut left at either end. */
function wholeCharacters(text: string): string {
  return text.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
}
