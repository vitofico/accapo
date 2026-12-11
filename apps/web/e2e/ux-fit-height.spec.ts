import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test("fit page follows height-only pane resize using the shrunken page base", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 1000 });
  await gotoEditor(page);
  await page
    .locator('[data-testid="editor"] .cm-content')
    .fill(
      "#set page(width: 800pt, height: 1100pt, margin: 20pt)\n= Fit page\nA paragraph.",
    );
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  const fit = page.getByRole("button", { name: "Fit page", exact: true });
  await fit.focus();
  await fit.click();
  const zoom = async () =>
    Number(
      (await page.getByTestId("preview-zoom-level").textContent())!.replace(
        "%",
        "",
      ),
    );
  await expect.poll(zoom).toBeLessThan(100);
  const before = await zoom();
  await page.setViewportSize({ width: 1200, height: 700 });
  await expect.poll(zoom).toBeLessThan(before);
  const dimensions = await page
    .getByTestId("preview")
    .evaluate((container) => ({
      viewport: container.clientHeight,
      page: container.querySelector("svg")!.getBoundingClientRect().height,
    }));
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 5);
});
