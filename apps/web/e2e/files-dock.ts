import { expect, type Page } from "@playwright/test";

/** Open the Files view in Contents, including when Outline was already open. */
export async function openFilesDock(page: Page): Promise<void> {
  const anyFile = page.getByTestId("project-file").first();
  if (await anyFile.isVisible().catch(() => false)) return;
  const contents = page.getByTestId("contents-toggle");
  if (await contents.getAttribute("aria-expanded") === "true") {
    await page.getByTestId("contents-drawer").getByRole("button", { name: "Files", exact: true }).click();
  } else {
    await contents.click();
  }
  await expect(anyFile).toBeVisible();
}
