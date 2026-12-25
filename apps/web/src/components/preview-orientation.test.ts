import { expect, it } from "vitest";
import { firstPage, pageGeometry } from "./preview-orientation.js";
it("keeps the same page and within-page location after page-size reflow", () => {
  const anchor = pageGeometry([1000, 1000, 1000]).pageAnchor(1250)!;
  expect(anchor).toEqual({ page: 1, fraction: 0.25 });
  expect(pageGeometry([800, 1200, 800]).anchorY(anchor)).toBe(1100);
});
it("clamps to the surviving last page and refuses unavailable geometry", () => {
  expect(
    pageGeometry(Array(100).fill(280)).pageAnchor(280 * 39 - 0.00000001)?.page,
  ).toBe(39);
  expect(pageGeometry([800, 800]).anchorY({ page: 4, fraction: 0.5 })).toBe(
    1200,
  );
  expect(pageGeometry([]).pageAnchor(4)).toBeNull();
  expect(pageGeometry([NaN]).anchorY({ page: 0, fraction: 0 })).toBeNull();
});
it("preserves subpixel snapping at uneven page boundaries and clamps overscroll", () => {
  const geometry = pageGeometry([880.5, 725.25, 690]);
  expect(geometry.total).toBe(2295.75);
  expect(geometry.pageAnchor(-5)).toEqual({ page: 0, fraction: 0 });
  expect(geometry.pageAnchor(879.74)?.page).toBe(0);
  expect(geometry.pageAnchor(879.75)).toEqual({ page: 1, fraction: 0 });
  expect(geometry.pageAnchor(1605)).toEqual({ page: 2, fraction: 0 });
  expect(geometry.pageAnchor(3000)).toEqual({ page: 2, fraction: 1 });
});
it("finds distant pages in logarithmically many probes", () => {
  let probes = 0;
  expect(
    firstPage(16384, (i) => {
      probes++;
      return i >= 16000;
    }),
  ).toBe(16000);
  expect(probes).toBeLessThanOrEqual(15);
});
