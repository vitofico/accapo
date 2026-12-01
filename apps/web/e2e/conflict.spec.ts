import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";
import { openProposalReview } from "./proposal-helpers.js";

/** The demo's first block targets the original source, so replacing it conflicts. */
test("conflict-aware review blocks Accept instead of clobbering concurrent edits", async ({
  page,
}) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();
  await openProposalReview(page);
  await page.getByTestId("proposal-review-close").click();

  // Closing review preserves the pending proposal while the author keeps editing.
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("Completely different document now.");
  await page.getByTestId("collapse-sidebar").click();
  await openProposalReview(page);

  // The comparison is rebuilt from current source and refuses an unsafe apply.
  const review = page.getByTestId("proposal-review-workspace");
  await expect(review).toContainText(
    /conflict|no longer match|could not apply/i,
  );
  await expect(page.getByTestId("accept")).toBeDisabled();
  await expect(page.getByTestId("reject")).toBeEnabled();
  await expect(page.getByTestId("refine-proposal")).toBeEnabled();
  await expect(page.getByTestId("diff-review")).toBeVisible();

  // The conflict and recovery controls remain available with Agent closed.
  await expect(review).toBeVisible();
  await expect(page.getByTestId("accept")).toBeDisabled();
  await page.getByTestId("proposal-review-refresh").click();
  await expect(page.getByTestId("accept")).toBeDisabled();
  await page.getByTestId("proposal-review-close").click();
  await expect(editor).toHaveText("Completely different document now.");
  await expect(editor).not.toContainText("Inserted by the Galley demo agent.");
  await expect(page.getByTestId("proposal-review-open")).toBeVisible();
});
