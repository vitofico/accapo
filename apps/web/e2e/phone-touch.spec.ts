import { expect, test } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("phone review stays reachable as the available height changes", async ({
  page,
}) => {
  const tab = (name: string) =>
    page.locator(`[data-testid="tab"][data-tab="${name}"]`);
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await tab("agent").tap();
  const request = page.getByTestId("agent-request");
  await request.tap();
  await page.setViewportSize({ width: 390, height: 505 });
  await request.fill("Add a short sample section");
  await page.getByTestId("agent-send").tap();
  await page.setViewportSize({ width: 390, height: 844 });
  const review = page.getByTestId("proposal-review-open");
  await expect(review).toBeVisible({ timeout: 60_000 });
  await tab("preview").tap();
  await tab("agent").tap();
  await review.tap();
  const workspace = page.getByTestId("proposal-review-workspace");
  await workspace.getByTestId("accept").tap();
  await expect(workspace).toHaveCount(0);
  await tab("editor").tap();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Inserted by the Accapo demo agent.");
  await tab("preview").tap();
  await expect(
    page.locator('[data-testid="preview"] svg').first(),
  ).toBeVisible();
});
