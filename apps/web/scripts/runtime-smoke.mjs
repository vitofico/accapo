/** Runs from the test-stage image against the exact runtime candidate on an isolated network. */
import { chromium, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    baseURL: process.env.GALLEY_RUNTIME_URL,
    acceptDownloads: true,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() =>
    localStorage.setItem("galley.onboarding.coachOverlay.v1", "dismissed"),
  );
  await page.goto("/p/runtime-image-smoke");
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 90_000,
  });
  const contents = page.getByTestId("contents-toggle");
  if ((await contents.getAttribute("aria-expanded")) !== "true")
    await contents.click();
  await page.getByTestId("upload-binary-input").setInputFiles({
    name: "runtime.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    '= Runtime candidate\n\nPersistent glyphs and an asset.\n\n#image("/runtime.png", width: 1cm)',
  );
  await expect(
    page.locator('[data-testid="preview"] image').first(),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.reload();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Persistent glyphs");
  await expect(
    page.locator('[data-testid="preview"] image').first(),
  ).toBeVisible({ timeout: 60_000 });
  expect(
    await page.locator('[data-testid="preview"] svg path').count(),
  ).toBeGreaterThan(0);
  await page.getByTestId("export-menu-button").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-pdf").click(),
  ]);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  expect(bytes.length).toBeGreaterThan(100);
  expect(errors).toEqual([]);
} finally {
  await browser.close();
}
