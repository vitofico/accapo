import { expect, test } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test("slash commands consume only the chosen token and Escape leaves typing alone", async ({
  page,
}) => {
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/plot");
  const menu = page.locator(".cm-tooltip-autocomplete");
  await expect(menu).toContainText("Create plot");
  await page.keyboard.press("Escape");
  await expect(editor).toContainText("/plot");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/cite");
  await expect(menu).toContainText("Add a citation");
  await menu.getByText("Add a citation", { exact: true }).click();
  await expect(page.getByTestId("citation-panel")).toBeVisible();
  await expect(editor).not.toContainText("/cite");
  await expect(editor).toContainText("/plot");
});

test("pinned commands persist and the palette can find aliases across words", async ({
  page,
}) => {
  await gotoEditor(page);
  await page.getByTestId("browse-insert").click();
  await page.getByRole("button", { name: "Pin Add a citation" }).click();
  await expect(page.locator(".tool-action").first()).toContainText(
    "Add a citation",
  );
  await page.reload();
  await page.getByTestId("palette-button").click();
  const selected = page
    .getByTestId("command-palette")
    .getByRole("option", { selected: true });
  await expect(selected).toContainText("Add a citation");
  await page.getByTestId("command-palette-input").fill("add DOI");
  await expect(selected).toContainText("Add a citation");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("citation-panel")).toBeVisible();
  await page.getByTestId("palette-button").click();
  await page.getByRole("button", { name: /Unpin/ }).click();
  await expect(
    page.locator(".cmd-palette-group").filter({ hasText: "Recent" }),
  ).toContainText("Add a citation");
});

test("selection toolbar opens AI revision or cites after the passage", async ({
  page,
}) => {
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("Keep this passage");
  await page.keyboard.press("ControlOrMeta+a");
  await page.locator(".cm-comment-bubble").getByText("Revise · AI").click();
  await page.getByRole("button", { name: "Make shorter" }).click();
  await expect(page.getByTestId("revise-selection-input")).toHaveValue(
    "Make shorter",
  );
  await page.keyboard.press("Escape");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.locator(".cm-comment-bubble").getByText("Cite").click();
  await expect(page.locator(".insert-target")).toContainText("Line 1");
  await expect(page.locator(".insert-target")).not.toContainText(
    "Replace selection",
  );
  await expect(editor).toHaveText("Keep this passage");
});

test("phone catalog opens a focused table workflow and inserts a starter table", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoEditor(page);
  await page.getByTestId("browse-insert").click();
  await page.getByRole("searchbox", { name: "Search tools" }).fill("table");
  await page.locator(".tool-action").first().click();
  await page.getByRole("button", { name: /editable 2/ }).click();
  await expect(page.getByTestId("insert-dock")).toBeHidden();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("#table(");
});
