/**
 * Word boundaries for scripts that are written without spaces. PURE.
 *
 * Counting and lexical ranking both read words as runs between spaces, so a whole
 * Chinese sentence would be one word. This puts spaces around the words of such
 * runs and returns every other text unchanged.
 */

// The prolonged sound mark (U+30FC) belongs to no single script.
const UNSPACED_RUN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu;

let segmenter: Intl.Segmenter | undefined;

/** Words of one run; overlapping character pairs where the runtime has no segmenter. */
function wordsOf(run: string): string[] {
  if (typeof Intl.Segmenter === "function") {
    // One per run would take most of the time in a long document.
    segmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
    return Array.from(segmenter.segment(run), (part) => part.segment);
  }
  const chars = [...run];
  return chars.length < 3
    ? [run]
    : chars.slice(1).map((char, i) => chars[i]! + char);
}

export function spaceUnspacedWords(text: string): string {
  return text.replace(UNSPACED_RUN_RE, (run) => ` ${wordsOf(run).join(" ")} `);
}
