import { expect, test, type Locator } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { openDocumentTools } from "./document-tools.js";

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

test("closing a panel, sharing and Settings give a finger enough room", async ({ page }) => {
  const roomy = async (target: Locator, side: "width" | "height" = "height") =>
    // Firefox reports 43.999998 for a height of 44px.
    expect((await target.boundingBox())![side]).toBeGreaterThan(43.99);
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openDocumentTools(page);
  const close = page.locator(".workspace-tools-host .docked-panel-close");
  await roomy(close);
  await roomy(close, "width");

  await close.tap();
  await page.getByTestId("share-button").tap();
  await roomy(page.getByTestId("start-share"));

  await page.goto("/settings");
  await roomy(page.getByTestId("settings-back"));
  await roomy(page.getByTestId("settings-display-name-save"));
  await roomy(page.locator(".settings-nav a").first());
});

test.describe("tablet", () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  test("a divider follows a drag that starts beside its line", async ({ page, browserName }) => {
    test.skip(browserName === "firefox", "with touch emulated, Firefox sends no pointer events for the mouse");
    await gotoEditor(page);
    await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
      timeout: 60_000,
    });
    const editor = page.locator(".panes > .editor");
    const before = (await editor.boundingBox())!.width;
    const line = (await page.locator('[data-testid="splitter"][data-left="editor"]').boundingBox())!;
    await page.mouse.move(line.x + line.width + 10, line.y + 200);
    await page.mouse.down();
    await page.mouse.move(line.x + line.width - 90, line.y + 200, { steps: 4 });
    await page.mouse.up();
    expect((await editor.boundingBox())!.width).toBeLessThan(before - 60);
  });
});
