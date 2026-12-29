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

  // Each side's change is shown on its own, and the full texts on request.
  await expect(review.getByRole("heading", { name: "Changed meanwhile" })).toBeVisible();
  await expect(review.getByRole("heading", { name: "Agent change" })).toBeVisible();

  // The hand-written resolution survives Escape, a refresh and closing the review.
  const resolution = review.getByLabel("Resolved candidate");
  await resolution.fill("Both changes together.");
  await resolution.press("Escape");
  await expect(review).toBeVisible();
  await expect(resolution).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  await editor.click();
  await page.keyboard.insertText("Newer: ");
  await openProposalReview(page);
  await expect(resolution).toHaveValue("Both changes together.");
  await expect(review).toContainText("for an earlier version of the document");

  // The conflict and recovery controls remain available with Agent closed.
  await expect(review).toBeVisible();
  await expect(page.getByTestId("accept")).toBeDisabled();
  await page.getByTestId("proposal-review-refresh").click();
  await expect(page.getByTestId("accept")).toBeDisabled();
  await page.getByTestId("proposal-review-close").click();
  await expect(editor).toContainText("Completely different document now.");
  await expect(editor).not.toContainText("Inserted by the Accapo demo agent.");
  await expect(page.getByTestId("proposal-review-open")).toBeVisible();
});
