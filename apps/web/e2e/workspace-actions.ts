import { type Page } from "@playwright/test";

/** Invoke a secondary tool through its visible workspace menu. */
export async function chooseWorkspaceAction(page: Page, id: string): Promise<void> {
  await page.getByTestId("palette-button").click();
  await page.locator(`[data-command-id="${id}"]`).click();
}
