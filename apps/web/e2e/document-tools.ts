import { chooseWorkspaceAction } from "./workspace-actions.js";
import { expect, type Page } from "@playwright/test";

/** Open the document tools dock without toggling an already open dock closed. */
export async function openDocumentTools(page: Page): Promise<void> {
  if (!(await page.locator(".workspace-tools-host").isVisible())) {
    await chooseWorkspaceAction(page, "document-tools");
  }
  await expect(page.locator(".workspace-tools-host")).toBeVisible();
}
