import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";

test.use({ colorScheme: "light" });

test("workspace mode preserves proof paper and Typst author colours", async ({ page }) => {
  await gotoEditor(page);
  const proof = page.locator(".preview-page svg").first();
  await expect(proof).toBeVisible({ timeout: 60_000 });
  await expect(proof).toHaveCSS("background-color", "rgb(253, 252, 249)");

  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('#rect(width: 20pt, height: 20pt, fill: rgb("#31698a"))');
  const authoredFill = proof.locator('[fill="#31698a"]');
  await expect(authoredFill).toHaveCSS("fill", "rgb(49, 105, 138)");

  await chooseWorkspaceAction(page, "toggle-theme");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(proof).toHaveCSS("background-color", "rgb(253, 252, 249)");
  await expect(authoredFill).toHaveCSS("fill", "rgb(49, 105, 138)");
});
