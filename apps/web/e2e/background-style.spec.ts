import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test("background choice persists independently of colour and mode", async ({
  page,
}) => {
  await page.goto("/settings#appearance");
  await expect(page.getByTestId("settings-background-artwork")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page
      .getByTestId("settings-background-artwork")
      .locator(".background-preview"),
  ).toBeVisible();
  await page.getByTestId("settings-background-plain").click();
  await page.getByTestId("settings-skin-studio").click();
  await page.getByTestId("settings-theme-dark").click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute(
    "data-background-style",
    "plain",
  );
  await expect(page.locator("html")).toHaveAttribute("data-skin", "studio");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("settings-background-plain")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByTestId("settings-background-artwork").click();
  await page.goto("/library");
  await expect(page.getByTestId("library")).toBeVisible();
  const art = await page
    .getByTestId("library")
    .evaluate((el) => getComputedStyle(el, "::before").backgroundImage);
  expect(art).toContain("paper-strata.webp");
  await page.goto("/settings");
  await page.getByTestId("settings-background-plain").click();
  await page.goto("/library");
  await expect(page.getByTestId("library")).toBeVisible();
  const plain = await page
    .getByTestId("library")
    .evaluate((el) => getComputedStyle(el, "::before").content);
  expect(plain).toBe("none");
});

test("Golden Ochre artwork appears in workspace chrome and follows Plain", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/library");
  const library = page.getByTestId("library");
  await expect(library).toBeVisible();
  expect(await library.evaluate((el) => getComputedStyle(el, "::before").backgroundImage))
    .toMatch(/radial-gradient.*conic-gradient/);

  await gotoEditor(page);
  const viewbar = page.locator(".workspace-viewbar");
  const proof = page.locator(".preview-page svg").first();
  await expect(viewbar).toBeVisible();
  expect(await viewbar.evaluate((el) => getComputedStyle(el, "::after").backgroundImage))
    .toMatch(/radial-gradient.*conic-gradient/);
  await expect(proof).toHaveCSS("background-color", "rgb(253, 252, 249)");

  const editorUrl = page.url();
  await page.goto("/settings#appearance");
  await page.getByTestId("settings-background-plain").click();
  await page.goto(editorUrl);
  await expect(viewbar).toBeVisible();
  expect(await viewbar.evaluate((el) => getComputedStyle(el, "::after").content)).toBe("none");
  await expect(proof).toHaveCSS("background-color", "rgb(253, 252, 249)");

  await page.goto("/library");
  await expect(library).toBeVisible();
  expect(await library.evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");
});
