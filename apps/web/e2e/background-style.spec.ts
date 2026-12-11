import { test, expect } from "@playwright/test";

test("Paper Layers is the default and Plain persists across palette and mode changes", async ({
  page,
}) => {
  await page.goto("/settings#appearance");
  const options = page.getByRole("group", { name: "Background style" });
  await expect(options.getByRole("button")).toHaveCount(2);
  await expect(page.getByTestId("settings-background-paper-layers")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.getByTestId("settings-background-plain").click();
  await page.getByTestId("settings-skin-studio").click();
  await page.getByTestId("settings-theme-dark").click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-background-style", "plain");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "studio");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("settings-background-plain")).toHaveAttribute("aria-pressed", "true");

  await page.goto("/library");
  const library = page.getByTestId("library");
  await expect(library).toBeVisible();
  expect(await library.evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");
});

for (const stored of ["artwork", "ochre-corner"]) {
  test(`saved ${stored} uses Paper Layers and keeps Press and dark mode`, async ({ page }) => {
    await page.addInitScript((background) => {
      localStorage.setItem("galley.backgroundStyle", background);
      localStorage.setItem("galley.skin", "press");
      localStorage.setItem("galley.theme", "dark");
    }, stored);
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
}
