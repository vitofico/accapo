/**
 * Preview → PNG capture (roadmap #10 wiring) — a hand-rolled, browser-only
 * rasterizer with NO new dependencies. The vision cores (judgeLayout) want a
 * bitmap of the live preview; the preview is an inline SVG string, so we draw it
 * onto a `<canvas>` via an `Image` and read back a PNG data URL.
 *
 * FAIL-CLOSED by design: every failure mode — empty/garbage SVG, no Canvas in
 * the environment, a tainted canvas (cross-origin image refs make `toDataURL`
 * throw a SecurityError), or a load error — resolves to `null` rather than
 * throwing or returning a half-baked value. The caller treats `null` as "could
 * not capture" and never feeds it to the model.
 *
 * Pure of React; the single browser-API touch point (`Image`/`Canvas`) is what
 * keeps this out of the Node unit env, so the consumer (figure-vision-tools)
 * takes the capture as an INJECTABLE function and tests stub it.
 */

/** The capture seam the vision tools depend on. Returns a PNG data URL or null. */
export type SvgToPngCapture = (svg: string) => Promise<string | null>;

/**
 * Rasterize an inline SVG string to a PNG data URL using the browser's
 * `Image` + `Canvas`. Resolves to `null` on ANY failure (fail-closed):
 *  - missing/blank/non-SVG input,
 *  - no `Image`/`document`/Canvas-2d support,
 *  - image load error (malformed SVG),
 *  - tainted-canvas SecurityError on `toDataURL`.
 *
 * @param svg   the inline `<svg>…</svg>` markup of the live preview.
 * @param scale optional device-pixel multiplier for a crisper capture (default 1).
 */
export function svgToPngDataUrl(
  svg: string,
  scale = 1,
): Promise<string | null> {
  // Guard 1: input must look like SVG markup. A blank or non-SVG string can
  // never rasterize — fail closed before touching any browser API.
  if (typeof svg !== "string" || !/<svg[\s>]/i.test(svg)) {
    return Promise.resolve(null);
  }

  // Guard 2: the browser APIs must exist. In the Node unit env they don't, so a
  // direct call (rather than the injected stub) degrades to null, never a throw.
  if (
    typeof document === "undefined" ||
    typeof Image === "undefined" ||
    typeof URL === "undefined"
  ) {
    return Promise.resolve(null);
  }

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let objectUrl: string | null = null;
    const cleanup = () => {
      if (objectUrl && typeof URL.revokeObjectURL === "function") {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          /* ignore */
        }
      }
    };

    try {
      const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
      objectUrl = URL.createObjectURL(blob);
    } catch {
      cleanup();
      done(null);
      return;
    }

    const img = new Image();

    img.onerror = () => {
      cleanup();
      done(null);
    };

    img.onload = () => {
      try {
        const width = Math.max(
          1,
          Math.round((img.naturalWidth || img.width || 0) * scale),
        );
        const height = Math.max(
          1,
          Math.round((img.naturalHeight || img.height || 0) * scale),
        );
        if (!Number.isFinite(width * height) || width * height > 4_000_000) {
          cleanup();
          done(null);
          return;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          cleanup();
          done(null);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        // toDataURL throws a SecurityError if the canvas is tainted (e.g. the SVG
        // referenced a cross-origin raster). Fail closed on that path too.
        canvas.toBlob((blob) => {
          cleanup();
          if (!blob) {
            done(null);
            return;
          }
          void blob
            .arrayBuffer()
            .then(async (buffer) => {
              const { bytesToBase64 } = await import("@galley/compiler");
              done(
                `data:image/png;base64,${bytesToBase64(new Uint8Array(buffer))}`,
              );
            })
            .catch(() => done(null));
        }, "image/png");
      } catch {
        cleanup();
        done(null);
      }
    };

    try {
      img.src = objectUrl;
    } catch {
      cleanup();
      done(null);
    }
  });
}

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
