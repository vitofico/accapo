import { parseSvgTextRuns } from "@galley/compiler";
export function renderedProjectText(svg: string | null): string {
  return parseSvgTextRuns(svg)
    .map((run) => run.text)
    .join(" ");
}
export const COUNT_RULES = {
  source:
    "Active source file, including Typst markup, imports and comments. Whitespace-separated tokens.",
  selection:
    "Selected source text, including any markup. Whitespace-separated tokens.",
  rendered:
    "Extractable text from all compiled pages, including headings, captions, bibliography, page numbers and repeated headers/contents entries. Whitespace-separated text-run tokens; equations or outlined text may be incomplete.",
};
