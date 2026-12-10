import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test.use({ colorScheme: "light" });

test("fresh installs offer Golden Ochre and Studio, with Golden Ochre active", async ({ page }) => {
  await page.goto("/library");
  await expect(page.getByTestId("library")).toHaveCSS("background-color", "rgb(246, 241, 231)");
  await page.goto("/settings#appearance");
  const choices = page.getByRole("group", { name: "Colour palette" });
  await expect(choices.getByRole("button")).toHaveCount(2);
  await expect(page.getByTestId("settings-skin-golden-ochre")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(246, 241, 231)");
});

test("Studio and mode selections persist across the settings, library and editor", async ({ page }) => {
  await page.goto("/settings#appearance");
  await page.getByTestId("settings-skin-studio").click();
  await page.getByTestId("settings-theme-dark").click();
  await page.reload();
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-theme-dark")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "studio");

  await page.goto("/library");
  await expect(page.getByTestId("library")).toHaveCSS("background-color", "rgb(16, 17, 19)");
  await gotoEditor(page);
  await expect(page.getByTestId("editor")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-skin", "studio");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.goto("/settings#appearance");
  await page.getByTestId("settings-skin-golden-ochre").click();
  await page.reload();
  await expect(page.getByTestId("settings-skin-golden-ochre")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(41, 38, 33)");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("galley.skin"))).toBe("golden-ochre");
});

test("previously saved Press keeps its original palette and stored mode", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("galley.skin", "press");
    localStorage.setItem("galley.theme", "light");
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings#appearance");
  await page.reload();
  await expect(page.getByText("This device uses your saved Press palette.")).toBeVisible();
  await expect(page.getByRole("group", { name: "Colour palette" }).getByRole("button")).toHaveCount(2);
  await expect(page.getByTestId("settings-theme-light")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "press");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(244, 239, 228)");

  await page.goto("/library");
  await expect(page.getByTestId("library")).toHaveCSS("background-color", "rgb(244, 239, 228)");
});
