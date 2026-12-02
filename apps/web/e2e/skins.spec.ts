import { test, expect } from "@playwright/test";

/**
 * Skin switching + persistence — end-to-end gate.
 *
 * The skin system (skin.ts) is orthogonal to theme.ts's light/dark mode:
 *   "studio" = tangerine brand (#f0510e) with a darker action fill (#ab411c),
 *              the default when data-skin is absent
 *   "press"  = gold accent (#e8b04b), data-skin="press" on :root
 *
 * Assertions:
 *   1. Fresh load (cleared storage) → no data-skin attribute and Studio colors.
 *   2. Click Press in Settings → data-skin="press"; --accent gold
 *      rgb(232, 176, 75); choice persisted to localStorage.
 *   3. Reload → data-skin="press" still present (persistence round-trip).
 *   4. Click Studio → attribute removed and its action fill restored.
 */

/** Read the computed value of a CSS custom property on :root. */
function themeColor(page: import("@playwright/test").Page, property: string) {
  return page.evaluate((name) => {
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue(name)
      .trim();
    // May arrive as "#rrggbb" or "rgb(r, g, b)" depending on browser; normalise
    // to lowercase for comparison.
    return raw.toLowerCase();
  }, property);
}

test.use({ colorScheme: "light" });

test("skins: fresh load defaults to Studio brand and action colors", async ({ page }) => {
  // Clear any stored skin before the app boots.
  await page.addInitScript(() => {
    try {
      localStorage.removeItem("galley.skin");
    } catch {
      /* storage unavailable */
    }
  });

  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // Studio is the default = ABSENCE of the attribute.
  await expect(page.locator("html")).not.toHaveAttribute("data-skin");

  // The studio-skin button reflects the default selection.
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "false");

  expect(["#f0510e", "rgb(240, 81, 14)"]).toContain(await themeColor(page, "--brand"));
  expect(["#ab411c", "rgb(171, 65, 28)"]).toContain(await themeColor(page, "--accent"));
});

test("skins: choosing Press sets data-skin, changes --accent, and persists to storage", async ({
  page,
}) => {
  // Ensure we start from Studio (no stored skin).
  await page.addInitScript(() => {
    try {
      localStorage.removeItem("galley.skin");
    } catch {
      /* storage unavailable */
    }
  });

  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // Click Press.
  await page.getByTestId("settings-skin-press").click();

  // data-skin="press" must appear on the document root immediately.
  await expect(page.locator("html")).toHaveAttribute("data-skin", "press");

  // aria-pressed flips.
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "false");

  // --accent becomes Press gold #e8b04b = rgb(232, 176, 75).
  const accent = await themeColor(page, "--accent");
  expect(["#e8b04b", "rgb(232, 176, 75)"]).toContain(accent);

  // Persisted to localStorage.
  const stored = await page.evaluate(() => localStorage.getItem("galley.skin"));
  expect(stored).toBe("press");
});

test("skins: Press choice persists across a page reload", async ({ page }) => {
  // Seed the stored skin BEFORE the app boots so the boot resolver picks it up.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("galley.skin", "press");
    } catch {
      /* storage unavailable */
    }
  });

  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // The boot must have reflected the stored skin onto the document root.
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.getAttribute("data-skin")),
  ).toBe("press");

  // The picker reflects the restored state.
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "true");
});

test("skins: switching back to Studio removes data-skin and restores its action fill", async ({
  page,
}) => {
  // Start from a persisted Press choice.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("galley.skin", "press");
    } catch {
      /* storage unavailable */
    }
  });

  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // Confirm we're in Press.
  await expect(page.locator("html")).toHaveAttribute("data-skin", "press");

  // Click Studio.
  await page.getByTestId("settings-skin-studio").click();

  // Studio = ABSENCE of the attribute.
  await expect(page.locator("html")).not.toHaveAttribute("data-skin");

  // aria-pressed flips back.
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "false");

  expect(["#ab411c", "rgb(171, 65, 28)"]).toContain(await themeColor(page, "--accent"));

  // Storage updated.
  const stored = await page.evaluate(() => localStorage.getItem("galley.skin"));
  expect(stored).toBe("studio");
});
