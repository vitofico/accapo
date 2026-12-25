export interface PageAnchor {
  page: number;
  fraction: number;
}

/** Find the first page satisfying a monotone predicate, or count if none do. */
export function firstPage(count: number, matches: (page: number) => boolean) {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (matches(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Build once per layout. Page tops also include the end of the last page. */
export function pageGeometry(heights: readonly number[]) {
  const tops = [0];
  const valid =
    heights.length > 0 && heights.every((h) => Number.isFinite(h) && h > 0);
  for (const height of heights) tops.push(tops[tops.length - 1]! + height);
  return {
    total: tops[heights.length]!,
    pageTop(page: number) {
      return tops[Math.max(0, Math.min(page, heights.length - 1))]!;
    },
    pageAnchor(y: number): PageAnchor | null {
      if (!valid) return null;
      // ScrollTop is rounded to CSS pixels. Treat the final subpixel of a page
      // as its next boundary instead of reporting page 39 after a page-40 jump.
      const page = firstPage(
        heights.length - 1,
        (i) => y < tops[i + 1]! - 0.75,
      );
      const fraction = (y - tops[page]!) / heights[page]!;
      return { page, fraction: Math.max(0, Math.min(1, fraction)) };
    },
    anchorY(anchor: PageAnchor): number | null {
      if (!valid) return null;
      const page = Math.min(anchor.page, heights.length - 1);
      return tops[page]! + anchor.fraction * heights[page]!;
    },
  };
}
