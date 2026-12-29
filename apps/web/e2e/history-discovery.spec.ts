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
