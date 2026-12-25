import { it, expect } from "vitest";
import { previewPageSizes } from "./preview-pages.js";
import { pageGeometry } from "./preview-orientation.js";
import { shouldRefit, fittedZoom, refitForResize } from "./preview-zoom.js";
it("keeps numeric zoom stable and refits only explicit fit modes", () => {
  expect(shouldRefit("manual")).toBe(false);
  expect(shouldRefit("fit-width")).toBe(true);
  expect(shouldRefit("fit-page")).toBe(true);
});
it("fits a page against the already-shrunk CSS base in narrow panes", () => {
  expect(fittedZoom("fit-page", 800, 1100, 400, 450)).toBe(82);
  expect(fittedZoom("fit-width", 800, 1100, 400, 450)).toBe(100);
  expect(fittedZoom("fit-page", 400, 550, 800, 1100)).toBe(200);
  expect(refitForResize("fit-page", false, true)).toBe(true);
  expect(refitForResize("fit-width", false, true)).toBe(false);
  expect(refitForResize("manual", true, true)).toBe(false);
});
it("navigates uneven page geometry including page forty", () => {
  const svg =
    '<svg viewBox="0 0 600 80000">' +
    Array.from(
      { length: 100 },
      (_, i) =>
        `<g class="typst-page" data-page-width="600" data-page-height="${i === 0 ? 900 : 800}"></g>`,
    ).join("") +
    "</svg>";
  const pages = previewPageSizes(svg);
  expect(pages).toHaveLength(100);
  expect(pageGeometry(pages.map((p) => p.heightPt)).pageTop(39)).toBe(31300);
  expect(previewPageSizes(null)).toEqual([]);
});
