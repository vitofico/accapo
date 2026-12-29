import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/**
 * H5 — a fresh local boot must not strand a novice on a near-blank page. A
 * one-time, NON-BLOCKING chooser banner surfaces the templates + the 1905 demo
 * (otherwise buried behind the unlabeled ⊞ glyph), and dismissal is permanent.
 * Non-blocking by design — it never overlays the editor (every other `/`-booting
 * spec runs with it present and stays green).
 */
test("first boot surfaces a demo chooser; dismissal is permanent", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  // The chooser greets the fresh local boot with the 1905 demo entry.
  const chooser = page.getByTestId("first-run-chooser");
  await expect(chooser).toBeVisible();
  // Templates are now on the Projects page — the chooser only has the demo + dismiss.
  await expect(page.getByTestId("first-run-templates")).toHaveCount(0);
  await expect(page.getByTestId("first-run-demo")).toBeVisible();

  // Dismiss and reload: the one-time chooser does NOT return.
  await page.getByTestId("first-run-dismiss").click();
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await expect(page.getByTestId("first-run-chooser")).toHaveCount(0);
});

test("the chooser stays, with an explanation, when the demo cannot be created", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name === "galley-registry-v1" && args[1] === "readwrite") {
        IDBDatabase.prototype.transaction = transaction;
        throw new DOMException("Test quota", "QuotaExceededError");
      }
      return transaction.apply(this, args);
    };
  });
  await page.getByTestId("first-run-demo").click();
  await expect(page.getByTestId("accept-notice")).toContainText("Could not create this project");
  await expect(page.getByTestId("first-run-chooser")).toBeVisible();

  // The next try works, and the new project does not ask again.
  await page.getByTestId("first-run-demo").click();
  await expect(page).not.toHaveURL(/\/p\/e2e/);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await expect(page.getByTestId("first-run-chooser")).toHaveCount(0);
});

test("a double click on the demo creates one project", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await page.getByTestId("first-run-demo").evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(page).toHaveURL(/\/p\//);
  await expect(page.getByTestId("first-run-chooser")).toHaveCount(0);
  await page.goto("/library");
  // The starter project, the demo and the library's own sample.
  await expect(page.getByTestId("project-card")).toHaveCount(3);
});
