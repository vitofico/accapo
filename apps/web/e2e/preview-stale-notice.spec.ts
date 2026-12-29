import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/**
 * L4 — when a previously-good document is edited into a compile error, the
 * compiler keeps the last good page on screen (`useCompiler` only re-renders the
 * SVG on a successful compile). The preview then looks clean while the only error
 * cue is the status chip / the diagnostics list. A subtle edge banner now surfaces
 * the staleness ON the preview itself ("Showing last good render · N errors").
 */
test("L4: a compile error surfaces a stale-render banner over the retained good page", async ({
  page,
}) => {
  await gotoEditor(page);

  // Wait for the first good render (status flips to a page count, SVG visible).
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await expect(page.locator('[data-testid="preview"] svg').first()).toBeVisible();

  // OLD-PATH PIN: a clean, current render shows NO stale banner.
  await expect(page.getByTestId("preview-stale-notice")).toHaveCount(0);

  // Edit the document into a compile error (`#let` with no value).
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("= Title\n#let x =");

  // The compile fails: status + diagnostics report the error.
  await expect(page.getByTestId("status")).toContainText(/error/i, { timeout: 30_000 });
  await expect(page.getByTestId("diagnostics")).toContainText(/error/i);

  // L4: the stale-render banner now appears, naming the error count, while the
  // last good page is STILL on screen (the failed compile left it untouched).
  const banner = page.getByTestId("preview-stale-notice");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(/last good render/i);
  await expect(banner).toContainText(/error/i);
  await expect(page.locator('[data-testid="preview"] svg').first()).toBeVisible();

  // It leaves the page navigation free and shows its whole message.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 390) await page.getByRole("tab", { name: "Page" }).click();
    await expect(banner).toBeVisible();
    const nav = (await page.locator(".preview-page-nav").boundingBox())!;
    const notice = (await banner.boundingBox())!;
    expect(notice.y, `at ${width}px`).toBeGreaterThanOrEqual(nav.y + nav.height);
    expect(await banner.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test("typing does not move the preview or take its controls away", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  const follow = page.getByRole("button", { name: "Follow editor" });
  await expect(follow).toBeVisible();
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.evaluate(() => {
    const seen = new Set<string>();
    Object.assign(window, { previewShapes: seen });
    const box = (selector: string) => {
      const rect = document.querySelector(selector)!.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height].map(Math.round).join();
    };
    const button = [...document.querySelectorAll(".preview-page-nav button")].at(-1)!;
    const sample = () => {
      seen.add(`${box(".preview-page-nav")} ${box(".preview")} ${button.isConnected}`);
      requestAnimationFrame(sample);
    };
    sample();
  });
  await page.keyboard.type("Some words typed one after another.", { delay: 40 });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/);
  await expect(follow).toBeVisible();
  const shapes = await page.evaluate(() => [...(window as unknown as { previewShapes: Set<string> }).previewShapes]);
  expect(shapes).toHaveLength(1);
  expect(shapes[0]).toContain("true");
});
