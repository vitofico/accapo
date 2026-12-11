export interface PreviewPageSize {
  widthPt: number;
  heightPt: number;
}
/** Local combined SVG and remote page SVGs use the same typst-page metadata. */
export function previewPageSizes(svg: string | null): PreviewPageSize[] {
  if (!svg) return [];
  const pages: PreviewPageSize[] = [];
  for (const match of svg.matchAll(/<g\b[^>]*class="typst-page"[^>]*>/g)) {
    const widthPt = Number(/data-page-width="([\d.]+)"/.exec(match[0])?.[1]);
    const heightPt = Number(/data-page-height="([\d.]+)"/.exec(match[0])?.[1]);
    if (widthPt > 0 && heightPt > 0) pages.push({ widthPt, heightPt });
  }
  if (pages.length) return pages;
  const box =
    /<svg\b[^>]*viewBox="[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)"/.exec(svg);
  return box ? [{ widthPt: Number(box[1]), heightPt: Number(box[2]) }] : [];
}

export function pageTop(page: number, pages: PreviewPageSize[]): number {
  return pages
    .slice(0, Math.max(0, Math.min(page, pages.length - 1)))
    .reduce((sum, p) => sum + p.heightPt, 0);
}
