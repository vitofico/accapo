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

test("Escape leaves pinned Contents open and pinned", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await page.getByTestId("contents-toggle").click();
  await page.getByTestId("contents-pin").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("contents-pin")).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByTestId("contents-pin")).toHaveAttribute("aria-pressed", "true");

  // The Close button still closes it for good.
  await page.getByTestId("contents-drawer").getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByTestId("contents-drawer")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await expect(page.getByTestId("contents-drawer")).toHaveCount(0);
});

test("Escape closes the dialog over Contents, not Contents behind it", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__GALLEY_CONFIG__", {
      value: { managedProvider: { label: "Images" } },
    });
  });
  await page.route("**/auth/managed-models", (route) =>
    route.fulfill({ json: { partial: false, models: [] } }),
  );
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.getByTestId("contents-toggle").click();
  await expect(page.getByTestId("contents-drawer")).toBeVisible();
  await chooseWorkspaceAction(page, "generate-image");
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button").first().focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("contents-drawer")).toBeVisible();
});
