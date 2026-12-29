import { test, expect } from "@playwright/test";
import { chooseWorkspaceAction } from "./workspace-actions.js";
import { gotoEditor } from "./app-helpers.js";

test("compare a filtered pair in chronological order and narrow the diff", async ({
  page,
}) => {
  await page.goto("/?seed=einstein");
  await expect(page.getByTestId("status")).toContainText("page(s)", {
    timeout: 60000,
  });
  await chooseWorkspaceAction(page, "version-history");
  const search = page.getByLabel("Search loaded versions");
  await search.fill("27 September 1905");
  await page.getByTestId("select-version").check();
  await search.fill("30 June 1905");
  await page.getByTestId("select-version").check();
  await search.fill("nonexistent");
  await expect(page.getByTestId("history-version")).toHaveCount(0);
  await expect(page.getByTestId("history-compare-bar")).toContainText(
    /June.*→.*September/,
  );
  await page.getByTestId("compare-versions").click();
  const diff = page.getByTestId("version-compare");
  await diff.getByLabel("File changes").selectOption("changed");
  await expect(diff.getByTestId("vcompare-file")).toHaveCount(1);
  await diff.getByText("Collapse visible").click();
  await expect(diff.getByTestId("vcompare-diff")).toHaveCount(0);
  await diff.getByText("Expand visible").click();
  await expect(diff.getByTestId("vcompare-diff")).toBeVisible();
  await expect(diff.getByTestId("vcompare-diff")).toContainText("lines added");
  await diff.getByLabel("Filter by file path").fill("missing");
  await expect(diff.getByText("No files match")).toBeVisible();
  await diff.getByText("Reset filters").click();
  await expect(diff.getByTestId("vcompare-file").nth(1)).toBeVisible();
});

test("filter reading stops and remove only the matching position", async ({
  page,
}) => {
  await gotoEditor(page, { id: "reading-stops" });
  await expect(page.getByTestId("status")).toContainText("page(s)", {
    timeout: 60000,
  });
  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.getByTestId("status-chip").click();
  await page.getByText("Reading trail and reminders", { exact: true }).click();
  const input = page.getByLabel("Reading stop name");
  for (const name of ["Introduction", "Conclusion"]) {
    await input.fill(name);
    await input.press("Enter");
    await expect(input).toHaveValue("");
  }
  await page.getByLabel("Filter reading stops").fill("CONCL");
  await page.getByLabel("Remove stop 2").click();
  await page.getByRole("button", { name: "Clear filter" }).click();
  await expect(
    page.getByRole("button", { name: "Introduction", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Conclusion", exact: true }),
  ).toHaveCount(0);
});

test("a version saved in the background leaves the open History panel as it was", async ({
  page,
}) => {
  await gotoEditor(page, { id: "history-background" });
  await expect(page.getByTestId("status")).toContainText("page(s)", {
    timeout: 60000,
  });
  await chooseWorkspaceAction(page, "version-history");
  const name = page.getByTestId("save-version-name");
  await name.fill("Baseline");
  await page.getByTestId("save-version").click();
  await expect(page.getByTestId("history-version")).toHaveCount(1);
  await page.getByTestId("select-version").check();
  await page.getByTestId("restore-version-workbench").check();
  await page.getByTestId("auto-snapshot-toggle").check();
  await name.fill("Before the rev");
  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.keyboard.type(
    "enough separate edits to cross the snapshot threshold",
  );
  const rows = page.getByTestId("history-version");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Auto-snapshot");
  await expect(name).toHaveValue("Before the rev");
  await expect(page.getByTestId("restore-version-workbench")).toBeChecked();
  await expect(
    rows.filter({ hasText: "Baseline" }).getByTestId("select-version"),
  ).toBeChecked();
});

test("a comparison that fails after another one started shows no error", async ({ page }) => {
  await page.goto("/?seed=einstein");
  await expect(page.getByTestId("status")).toContainText("page(s)", { timeout: 60000 });
  await chooseWorkspaceAction(page, "version-history");
  await page.getByTestId("select-version").nth(0).check();
  await page.getByTestId("select-version").nth(1).check();
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    const held: (() => void)[] = [];
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === "trees" && held.length < 2) {
        // The first comparison waits here, and fails when the test says so.
        const { transaction } = this;
        const fail = transaction.onabort!;
        transaction.oncomplete = null;
        held.push(() => fail.call(transaction, new Event("abort")));
      }
      return get.call(this, key);
    };
    Object.assign(window, {
      heldLoads: held,
      failFirst: () => held.forEach((fail) => fail()),
    });
  });
  const compare = page.getByTestId("compare-versions");
  await compare.click();
  await page.waitForFunction(() => (window as unknown as { heldLoads: unknown[] }).heldLoads.length === 2);
  await compare.click();
  await expect(page.getByTestId("version-compare")).toBeVisible();
  const failed = page.waitForEvent("console", (message) => message.text().includes("version compare failed"));
  await page.evaluate(() => (window as unknown as { failFirst: () => void }).failFirst());
  await failed;
  await expect(page.getByTestId("version-compare")).toBeVisible();
  await expect(page.getByTestId("accept-notice")).toHaveCount(0);
});
