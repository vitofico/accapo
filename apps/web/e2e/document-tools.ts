import { expect, type Page } from "@playwright/test";

/** Open the document tools dock without toggling an already open dock closed. */
export async function openDocumentTools(page: Page): Promise<void> {
  const trigger = page.getByTestId("document-tools-button");
  if ((await trigger.getAttribute("aria-pressed")) !== "true") {
    await trigger.click();
  }
  await expect(page.locator(".workspace-tools-host")).toBeVisible();
}
