import { it, expect } from "vitest";
import { renderedProjectText } from "./manuscript-count.js";
import { countWords } from "./doc-stats.js";
it("keeps rendered manuscript, raw source and selection totals independent", () => {
  const source =
    '#include "chapter.typ"\n// three comment words\n= Heading\nBody words.\n#bibliography("refs.bib")';
  const run = (text: string, y: number) =>
    `<g class="typst-text" transform="translate(10,${y})"><foreignObject width="100" height="12"><div class="tsel">${text}</div></foreignObject></g>`;
  const svg = `<svg><g class="typst-page">${run("Heading", 10)}${run("Body words.", 30)}</g><g class="typst-page">${run("Included chapter words.", 810)}${run("A. Author. Reference.", 830)}</g></svg>`;
  // Independently counted visible tokens: 1 + 2 + 3 + 3 = 9.
  expect(countWords(renderedProjectText(svg))).toBe(9);
  expect(countWords("Body words.")).toBe(2);
  expect(countWords(source)).toBe(11);
  expect(renderedProjectText(null)).toBe("");
});
