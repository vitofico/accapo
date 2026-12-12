import { expect, test } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test("opt-in Resume keeps the cursor when leaving for Projects", async ({ page }) => {
  await gotoEditor(page, { id: "resume-location" });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  const status = page.getByTestId("status-chip");
  await expect(page.getByTestId("status")).toContainText("page(s)", { timeout: 60000 });
  await status.click();
  await page.getByText("Reading trail and reminders", { exact: true }).click();
  await page.getByLabel("Remember my cursor when leaving").check();
  await page.keyboard.press("Escape");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("Introduction\nThe last paragraph.");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  await page.getByTestId("open-library").click();
  await expect(page.getByTestId("library-new-project")).toBeVisible();
  await gotoEditor(page, { id: "resume-location" });
  await expect(editor).toContainText("The last paragraph.");
  await expect(page.getByTestId("status")).toContainText("page(s)", { timeout: 60000 });
  await status.click();
  await page.getByRole("button", { name: "Resume writing" }).click();
  await page.keyboard.press("Escape");
  await editor.focus();
  await page.keyboard.insertText(" here");
  await expect(editor).toContainText("The last paragraph here.");
});
