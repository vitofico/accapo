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

test("search shows a late match in a long line and keeps files folded while the text changes", async ({
  page,
}) => {
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    `${"Plain words. ".repeat(40)}A rare needle ${"and more. ".repeat(40)}`,
  );
  await page.keyboard.press("ControlOrMeta+Shift+f");
  const panel = page.getByTestId("search-panel");
  const input = panel.getByTestId("search-input");
  await input.fill("needle");
  const row = panel.getByTestId("search-result");
  await expect(row).toContainText("rare needle and more");
  const shown = await row.locator("mark").evaluate((mark) => {
    const hit = mark.getBoundingClientRect();
    const box = mark.parentElement!.getBoundingClientRect();
    return hit.left >= box.left && hit.right <= box.right;
  });
  expect(shown).toBe(true);

  const group = panel.locator(".search-file-path");
  await group.click();
  await expect(row).toHaveCount(0);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("Another needle.");
  await expect(group).toContainText("(2)");
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await input.fill("needl");
  await expect(row).toHaveCount(2);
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

test("the outline's Source button keeps Split view and opens the editor from Page view", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("= Root\n\nText\n\n== Branch\n");
  await page.getByTestId("view-split").click();
  await chooseWorkspaceAction(page, "outline");
  const source = page.getByRole("button", { name: /Open source for Branch/ });
  await source.click();
  await expect(editor.locator(".cm-activeLine")).toHaveText("== Branch");
  await expect(page.getByTestId("view-split")).toHaveAttribute("aria-pressed", "true");

  await page.getByTestId("view-preview").click();
  await source.click();
  await expect(editor).toBeVisible();
  await expect(page.getByTestId("view-write")).toHaveAttribute("aria-pressed", "true");
});

test("a passage link shows the editor in a project left in Page view", async ({ page }) => {
  await gotoEditor(page, { id: "passage-view" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("First line\nSecond line");
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  await page.getByTestId("view-preview").click();
  await expect(editor).toBeHidden();

  await page.goto("about:blank");
  await page.goto("/p/passage-view#passage?" + new URLSearchParams({ file: "main.typ", at: "14" }));
  await expect(editor).toBeVisible();
  await expect(editor.locator(".cm-activeLine")).toHaveText("Second line");
});
