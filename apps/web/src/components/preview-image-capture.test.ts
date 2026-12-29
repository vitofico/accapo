import { describe, it, expect } from "vitest";

describe("selected page capture", () => {
  it("encodes only selected pages within a shared pixel budget", async () => {
    const { captureSelectedPages } = await import("./preview-image-capture.js");
    const svg = `<svg viewBox="0 0 600 240000">${Array.from(
      { length: 300 },
      (_, i) =>
        `<g class="typst-page" transform="translate(0, ${i * 800})" data-page-width="600" data-page-height="800"><text>PAGE_${i + 1}_ONLY</text></g>`,
    ).join("")}</svg>`;
    const captures: Array<{ svg: string; width: number; height: number }> = [];
    const out = await captureSelectedPages(svg, [2, 40], {
      maxPixels: 100_000,
      rasterize: async (page, width, height) => {
        captures.push({ svg: page, width, height });
        return new Uint8Array([1]);
      },
    });
    expect(out.map((p) => p.pageNumber)).toEqual([2, 40]);
    expect(captures).toHaveLength(2);
    expect(captures[0]!.svg).toContain("PAGE_2_ONLY");
    expect(captures[1]!.svg).toContain("PAGE_40_ONLY");
    expect(captures.every((p) => !p.svg.includes("PAGE_1_ONLY"))).toBe(true);
    expect(
      captures.reduce((n, p) => n + p.width * p.height, 0),
    ).toBeLessThanOrEqual(100_000);
  });
  it("refuses unavailable pages before invoking the encoder", async () => {
    const { captureSelectedPages } = await import("./preview-image-capture.js");
    await expect(
      captureSelectedPages('<svg viewBox="0 0 10 10"></svg>', [2]),
    ).rejects.toThrow(/Choose|Per-page/);
  });
});
