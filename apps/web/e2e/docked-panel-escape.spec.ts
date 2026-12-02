import { chooseWorkspaceAction } from "./workspace-actions.js";
import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/**
 * M15 — the docked side panels (Files / Search / History / Outline) close on
 * Escape, not only via the ✕ (previously reachable only by tabbing). Non-modal:
 * Escape dismisses without trapping focus or closing on an outside-click, so a
 * docked panel still stays put while you work in the editor. They all share the
 * `DockedPanel` host, so proving one proves the contract.
 */
test("M15: a docked panel (History) closes on Escape", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });

  await chooseWorkspaceAction(page, "version-history");
  await expect(page.getByTestId("history-overlay")).toBeVisible();

  // Escape closes it — no ✕ click or tabbing needed.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("history-overlay")).toHaveCount(0);
});

test("M15: the Outline dock also closes on Escape (shared DockedPanel host)", async ({
  page,
}) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });

  await chooseWorkspaceAction(page, "outline");
  await expect(page.getByTestId("doc-outline")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("doc-outline")).toHaveCount(0);
});

test("Escape closes Share and keeps the underlying Outline dock open", async ({
  page,
}) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await chooseWorkspaceAction(page, "outline");
  await expect(page.getByTestId("doc-outline")).toBeVisible();
  await page.getByTestId("share-button").click();
  await expect(page.getByTestId("share-popover")).toBeVisible();
  // Use the trigger rather than an input: an editable target already defers
  // dock Escape, and would miss competing popover/dock dismissal listeners.
  await page.getByTestId("share-button").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("share-popover")).toHaveCount(0);
  await expect(page.getByTestId("doc-outline")).toBeVisible();
  await expect(page.getByTestId("share-button")).toBeFocused();
});
