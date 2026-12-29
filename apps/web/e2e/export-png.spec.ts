import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

/**
 * #17.5 raster off-ramp — "Export PNG". The rendered document can be downloaded
 * as an image: a single `.png` for a one-page doc, or a `.tar` of `page-N.png`
 * for a multi-page doc. This covers the browser-only canvas rasterize step that
 * the node unit gate can't (jsdom has no real canvas → no PNG bytes); the pure
 * splitting/packing logic is unit-tested in export-raster.test.ts.
 */

/** PNG 8-byte file signature. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWithPng(bytes: Uint8Array): boolean {
  return PNG_MAGIC.every((b, i) => bytes[i] === b);
}

async function checkPage(page: Page, bytes: Uint8Array, color: "red" | "blue") {
  expect(startsWithPng(bytes)).toBe(true);
  expect(Buffer.from(bytes.slice(-8, -4)).toString()).toBe("IEND");
  const fraction = await page.evaluate(async ({ base64, color }) => {
    const img = new Image();
    img.src = "data:image/png;base64," + base64;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0, 64, 64);
    const pixels = ctx.getImageData(0,0,64,64).data;
    let matches = 0;
    for (let i=0; i<pixels.length; i+=4) {
      const r = pixels[i]!, b = pixels[i+2]!;
      if (pixels[i+3]! > 200 && (color === "red" ? r-b : b-r) > 160) matches++;
    }
    return matches / 4096;
  }, { base64: Buffer.from(bytes).toString("base64"), color });
  expect(fraction).toBeGreaterThan(0.20);
}

const red = '#set page(width: 180pt, height: 180pt, margin: 10pt)\n#rect(width: 120pt, height: 120pt, fill: rgb("#ff0000"))';
const blue = '#rect(width: 120pt, height: 120pt, fill: rgb("#0000ff"))';

test("PDF and PNG exports are named after the project, and the PNG is a real one", async ({ page }) => {
  // Surface any in-page failure (the rasterize path uses Image/canvas at runtime)
  // as a test-visible error instead of a silent download timeout.
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") pageErrors.push(m.text());
  });

  await page.goto("/?seed=einstein");
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await expect(page.locator('[data-testid="preview"] svg').first()).toBeVisible();

  // Force a deterministic ONE-page document so the export takes the single-.png
  // branch. Replace the active editor's content with a tiny single-page doc.
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(red);
  // Wait for a recompile that reports exactly one page.
  await expect(page.getByTestId("status")).toHaveText(/1 page\(s\)/, { timeout: 60_000 });

  await page.getByTestId("project-name").click();
  await page.getByTestId("project-name-input").fill("Thesis: draft");
  await page.getByTestId("project-name-input").press("Enter");
  await page.getByTestId("export-menu-button").click();
  const [pdf] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-pdf").click(),
  ]);
  expect(pdf.suggestedFilename()).toBe("Thesis-draft.pdf");
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe("%PDF-");

  await page.getByTestId("export-menu-button").click();
  await expect(page.getByTestId("export-png")).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-png").click(),
  ]);
  expect(download.suggestedFilename()).toBe("Thesis-draft.png");

  // The downloaded bytes are a real PNG (valid 8-byte signature).
  const path = await download.path();
  expect(path).toBeTruthy();
  const bytes = new Uint8Array(await readFile(path!));
  expect(bytes.length).toBeGreaterThan(8);
  await checkPage(page, bytes, "red");
  expect(pageErrors).toEqual([]);
});

test("Export PNG of a multi-page doc downloads a .tar of page-N.png", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") pageErrors.push(m.text());
  });

  await page.goto("/?seed=einstein");
  // The default workspace (Einstein 1905) renders multiple pages.
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await expect(page.locator('[data-testid="preview"] svg').first()).toBeVisible();

  // Build a deterministic multi-page doc (a forced page break).
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(red + "\n#pagebreak()\n" + blue);
  await expect(page.getByTestId("status")).toHaveText(/2 page\(s\)/, { timeout: 60_000 });

  await page.getByTestId("export-menu-button").click();
  await expect(page.getByTestId("export-png")).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-png").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^Annus-Mirabilis-1905-pages\.tar$/);

  // Read each ustar member independently, including its declared length and padding.
  const path = await download.path();
  const bytes = await readFile(path!);
  let offset = 0;
  for (const [name,color] of [["page-1.png","red"],["page-2.png","blue"]] as const) {
    const header = bytes.subarray(offset,offset+512);
    expect(header.toString("ascii",0,100).split("\0")[0]).toBe(name);
    const size = parseInt(header.toString("ascii",124,136),8);
    expect(size).toBeGreaterThan(8);
    offset += 512;
    expect(offset+size).toBeLessThanOrEqual(bytes.length);
    await checkPage(page, bytes.subarray(offset,offset+size), color);
    offset += Math.ceil(size / 512) * 512;
  }
  expect(bytes.length-offset).toBeGreaterThanOrEqual(1024);
  expect(bytes.subarray(offset).every(value=>value===0)).toBe(true);
  expect(pageErrors).toEqual([]);
});
