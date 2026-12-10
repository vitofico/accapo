import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test("Paper Layers is the default and backgrounds persist across palette and mode changes", async ({
  page,
}) => {
  await page.goto("/settings#appearance");
  const options = page.getByRole("group", { name: "Background style" });
  await expect(options.getByRole("button")).toHaveCount(3);
  await expect(page.getByTestId("settings-background-paper-layers")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.getByTestId("settings-background-ochre-corner").click();
  await page.getByTestId("settings-skin-studio").click();
  await page.getByTestId("settings-theme-dark").click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-background-style", "ochre-corner");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "studio");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("settings-background-ochre-corner")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.goto("/library");
  const library = page.getByTestId("library");
  await expect(library).toBeVisible();
  expect(await library.evaluate((el) => getComputedStyle(el, "::before").backgroundImage))
    .toMatch(/radial-gradient.*conic-gradient.*radial-gradient/);
});

test("saved Artwork keeps Paper Layers, Press and the selected mode", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("galley.backgroundStyle", "artwork");
    localStorage.setItem("galley.skin", "press");
    localStorage.setItem("galley.theme", "dark");
  });
  await page.goto("/settings#appearance");
  await expect(page.getByTestId("settings-background-paper-layers")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("html")).toHaveAttribute("data-skin", "press");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.goto("/library");
  const library = page.getByTestId("library");
  await expect(library).toBeVisible();
  expect(await library.evaluate((el) => getComputedStyle(el, "::before").backgroundImage))
    .toContain("paper-strata.webp");
});

test("Ochre Corner paints the editor desk while Paper Layers restores the original editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/settings#appearance");
  await page.getByTestId("settings-background-ochre-corner").click();

  await gotoEditor(page);
  const editorUrl = page.url();
  const desk = page.locator(".center .preview");
  const proof = desk.locator(".preview-page svg").first();
  await expect(proof).toHaveCSS("background-color", "rgb(253, 252, 249)");
  expect(await desk.evaluate((el) => getComputedStyle(el).backgroundImage))
    .toMatch(/radial-gradient.*conic-gradient.*radial-gradient/);

  await page.goto("/settings#appearance");
  await page.getByTestId("settings-background-paper-layers").click();
  await page.goto(editorUrl);
  await expect(proof).toHaveCSS("background-color", "rgb(253, 252, 249)");
  expect(await desk.evaluate((el) => getComputedStyle(el).backgroundImage))
    .not.toMatch(/conic-gradient|paper-strata/);

  await page.goto("/settings#appearance");
  await page.getByTestId("settings-background-plain").click();
  await page.reload();
  await expect(page.getByTestId("settings-background-plain")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.goto("/library");
  const library = page.getByTestId("library");
  await expect(library).toBeVisible();
  expect(await library.evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");
});
