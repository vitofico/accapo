import { expect, type Page } from "@playwright/test";

/** Enter the dedicated review only after a completed in-app proposal exists. */
export async function openProposalReview(page: Page): Promise<void> {
  const entry = page.getByTestId("proposal-review-open");
  await expect(entry).toBeVisible({ timeout: 90_000 });
  await entry.click();
  await expect(page.getByTestId("proposal-review-workspace")).toBeVisible();
}
