/**
 * Page images of the live preview for the vision tools (roadmap #10 wiring). The
 * vision cores want a bitmap, and the preview is an inline SVG string, so the
 * chosen pages are cut out of it and drawn by the rasterizer the PNG export uses.
 *
 * A page that cannot be drawn throws. The caller says so and never sends the
 * model a substitute.
 */

/** The capture seam the layout judge depends on. Returns a PNG data URL or null. */
export type SvgToPngCapture = (svg: string) => Promise<string | null>;

/** One review sends at most this many page images. */
export const MAX_REVIEW_PAGES = 20;

/**
 * The pages named by "1-3, 5" in a document of `available` pages, each once, or
 * null when the text is not such a list, names a missing page or too many pages.
 */
export function parsePageSelection(
  text: string,
  available: number,
): number[] | null {
  const pages = new Set<number>();
  for (const part of text.split(",")) {
    const range = /^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/.exec(part);
    if (!range) return null;
    const first = Number(range[1]);
    const last = Number(range[2] ?? range[1]);
    if (first < 1 || last < first || last > available) return null;
    for (let page = first; page <= last; page++) pages.add(page);
  }
  return pages.size <= MAX_REVIEW_PAGES ? [...pages] : null;
}

/** Explicit selection only: page numbers are 1-based and the total bitmap budget
 * is shared across the selection. Unselected page markup never reaches rasterize. */
export async function captureSelectedPages(
  svg: string,
  pageNumbers: number[],
  options: {
    maxPixels?: number;
    rasterize?: import("../export-raster.js").RasterizeDeps["rasterize"];
  } = {},
): Promise<Array<{ pageNumber: number; png: Uint8Array }>> {
  if (!/<g\b[^>]*class="typst-page"/.test(svg)) {
    throw new Error(
      "Per-page geometry is unavailable; selected-page review cannot capture this proof.",
    );
  }
  const { splitSvgPages, browserRasterize } =
    await import("../export-raster.js");
  const pages = splitSvgPages(svg);
  const selection = [...new Set(pageNumbers)];
  const maxPixels = options.maxPixels ?? 8_000_000;
  if (
    !selection.length ||
    selection.length > MAX_REVIEW_PAGES ||
    !Number.isFinite(maxPixels) ||
    maxPixels < selection.length ||
    maxPixels > 20_000_000 ||
    selection.some((n) => !Number.isInteger(n) || n < 1 || n > pages.length)
  ) {
    throw new Error(
      "Choose 1–20 available pages within the capture pixel budget.",
    );
  }
  const perPage = Math.floor(maxPixels / selection.length);
  const out: Array<{ pageNumber: number; png: Uint8Array }> = [];
  for (const pageNumber of selection) {
    const page = pages[pageNumber - 1]!;
    if (!(page.widthPt > 0 && page.heightPt > 0))
      throw new Error("Page geometry is unavailable.");
    const scale = Math.min(
      2,
      Math.sqrt(perPage / (page.widthPt * page.heightPt)),
    );
    const width = Math.max(1, Math.floor(page.widthPt * scale));
    const height = Math.max(
      1,
      Math.min(Math.floor(perPage / width), Math.floor(page.heightPt * scale)),
    );
    out.push({
      pageNumber,
      png: await (options.rasterize ?? browserRasterize)(
        page.svg,
        width,
        height,
      ),
    });
  }
  return out;
}
