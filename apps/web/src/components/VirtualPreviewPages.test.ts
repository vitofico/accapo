import { expect, it } from "vitest";
import { createPageWindow } from "./VirtualPreviewPages.js";
it("keeps only visible and neighboring pages while preserving full-document positions", () => {
  const positions = Array.from({ length: 300 }, (_, i) => ({
    y: i * 800,
    height: 800,
  }));
  const pageWindow = createPageWindow(positions);
  expect(pageWindow(40000, 40800)).toEqual([48, 52]);
  const [first, last] = pageWindow(239000, 240000);
  expect(last).toBe(299);
  expect(last - first).toBeLessThanOrEqual(3);
});

import { svgPageLayout } from "../export-raster.js";

it("keeps a large glyph dictionary once for a hundred-page preview", () => {
  const shared =
    '<defs><path id="glyph" d="' + "M0 0 ".repeat(20_000) + '"/></defs>';
  const svg =
    '<svg viewBox="0 0 600 80000">' +
    shared +
    Array.from(
      { length: 100 },
      (_, i) =>
        `<g class="typst-page" transform="translate(0, ${i * 800})" data-page-width="600" data-page-height="800"><use href="#glyph"/></g>`,
    ).join("") +
    "</svg>";
  const layout = svgPageLayout(svg);
  expect(layout.shared).toBe(shared);
  expect(layout.groups).toHaveLength(100);
  expect(layout.groups[39]?.y).toBe(39 * 800);
  expect(
    layout.shared.length +
      layout.groups.reduce((n, g) => n + g.markup.length, 0),
  ).toBeLessThan(svg.length);
});

it("limits geometry reads to a binary search plus visible pages on scroll", () => {
  let reads = 0;
  const pageWindow = createPageWindow(
    Array.from({ length: 16384 }, (_, i) => ({
      get y() {
        reads++;
        return i * 800;
      },
      height: 800,
    })),
  );
  reads = 0;
  expect(pageWindow(12800000, 12800800)).toEqual([15998, 16002]);
  expect(reads).toBeLessThanOrEqual(18);
  expect(pageWindow(14000000, 14000001)).toEqual([16382, 16383]);
});
it("keeps the first overlapping page even when SVG page ends are out of order", () => {
  const pageWindow = createPageWindow([
    { y: 0, height: 1200 },
    { y: 400, height: 200 },
    { y: 800, height: 400 },
  ]);
  expect(pageWindow(900, 950, 0)).toEqual([0, 2]);
});
