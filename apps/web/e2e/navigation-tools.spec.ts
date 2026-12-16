import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";

test("search selections survive folding, and scope and selection reset independently", async ({
  page,
}) => {
  await page.goto("/?seed=einstein");
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  const panel = page.getByTestId("search-panel");
  const input = panel.getByTestId("search-input");
  await input.fill("patent office");
  const hits = panel.getByTestId("search-result");
  await expect(hits).toHaveCount(2);
  await input.press("ArrowDown");
  await expect(hits.first()).toBeFocused();
  await hits.first().press("ArrowUp");
  await expect(hits.last()).toBeFocused();
  await panel.getByTestId("search-replace-toggle").click();
  await panel.getByText("Exclude file").first().click();
  await expect(panel.getByTestId("search-replace-all")).toContainText("(1)");
  await panel.getByText("Collapse all").click();
  await expect(hits).toHaveCount(0);
  await panel.getByText("Expand all").click();
  await expect(
    panel.getByRole("checkbox", { name: /Include .*line/ }).first(),
  ).not.toBeChecked();
  await panel.getByText("Include all").click();
  await expect(panel.getByTestId("search-replace-all")).toContainText("(2)");
  await panel.getByText("Search scope").click();
  await panel.getByLabel("File extension").fill("csv");
  await panel.getByText("Search without filters").click();
  await expect(hits).toHaveCount(2);
  await panel.getByText("Clear search").click();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
});

test("outline filters and diagnostic filters recover to the full list", async ({
  page,
}) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("= Root\n== Branch\n");
  await chooseWorkspaceAction(page, "outline");
  const headings = page.getByTestId("doc-outline-item");
  await expect(headings).toHaveCount(2);
  await page.getByLabel("Filter headings").fill("branch");
  await expect(headings).toHaveCount(1);
  await page.getByLabel("Top level").check();
  await expect(headings).toHaveCount(0);
  await page.getByTestId("doc-outline").getByText("Show all").click();
  await expect(headings).toHaveCount(2);
  await page.keyboard.press("Escape");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("@unknownone and @unknowntwo");
  const diagnostics = page.getByTestId("diagnostics");
  await expect(diagnostics).toContainText("unknownone");
  await expect(diagnostics).toContainText("unknowntwo");
  await diagnostics.getByLabel("Filter diagnostics").fill("unknownone");
  await expect(diagnostics).toContainText("unknownone");
  await expect(diagnostics).not.toContainText("unknowntwo");
  await diagnostics.getByLabel("Filter diagnostics").fill("nomatch");
  await expect(diagnostics.getByText("Copy shown")).toBeDisabled();
  await diagnostics.getByText("Reset filters").click();
  await expect(diagnostics).toContainText("unknownone");
  await expect(diagnostics).toContainText("unknowntwo");
});
