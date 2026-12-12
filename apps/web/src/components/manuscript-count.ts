import { countWords, countChars } from "./doc-stats.js";
import { parseSvgTextRuns } from "@galley/compiler";
export function renderedProjectText(svg: string | null): string {
  return parseSvgTextRuns(svg)
    .map((run) => run.text)
    .join(" ");
}
/** Presentation only. Never use these counts as offsets or submission constraints. */
export function displayCounts(text: string, languageAware: boolean, locale: string, segmenter: typeof Intl.Segmenter | null = Intl.Segmenter) {
  if (!languageAware || !segmenter) return { words: countWords(text), chars: countChars(text), estimated: false };
  let words = 0;
  let chars = 0;
  for (const token of new segmenter(locale, { granularity: "word" }).segment(text)) {
    if (token.isWordLike) words++;
  }
  for (const _ of new segmenter(locale, { granularity: "grapheme" }).segment(text)) chars++;
  return { words, chars, estimated: true };
}

export const COUNT_RULES = {
  source:
    "Active source file, including Typst markup, imports and comments.",
  selection:
    "Selected source text, including any markup.",
  rendered:
    "Extractable text from all compiled pages, including headings, captions, bibliography, page numbers and repeated headers/contents entries. Equations or outlined text may be incomplete.",
};
