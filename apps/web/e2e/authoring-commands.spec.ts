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
  await page.locator(".cm-comment-bubble").getByText("Revise").click();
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

test("Review limits the agent to feedback on the captured passage", async ({
  page,
}) => {
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("Keep my original words.");
  await page.keyboard.press("ControlOrMeta+a");
  await page
    .locator(".cm-comment-bubble")
    .getByText("Review", { exact: true })
    .click();
  await page.getByRole("button", { name: "Check clarity" }).click();
  await page.getByTestId("revise-selection-submit").click();
  await expect(page.getByTestId("agent-transcript")).toContainText(
    "Check clarity",
  );
  await expect(
    page.locator(".agent-context-controls summary").first(),
  ).toContainText("Selected passage only");
  await expect(
    page
      .getByTestId("agent-transcript")
      .locator(".agent-turn-assistant")
      .last(),
  ).toContainText("tailored feedback");
  await expect(page.getByTestId("accept")).toHaveCount(0);
  await expect(editor).toHaveText("Keep my original words.");
});

test("short windows keep Export accessible and phone Menu offers every export action", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await gotoEditor(page);
  await page.getByTestId("share-button").click();
  const trigger = page.getByTestId("export-menu-button");
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("share-popover")).toHaveCount(0);
  await page.keyboard.press("End");
  await expect(page.getByTestId("verify-saved-archive")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByTestId("palette-button").click();
  for (const id of [
    "export-pdf",
    "export-png",
    "export-png-range",
    "export-latex",
    "export-bundle",
    "export-git-repo",
    "export-history-backup",
    "export-latest-backup",
    "verify-recovery-backup",
    "verify-saved-archive",
  ])
    await expect(page.locator(`[data-command-id="${id}"]`)).toHaveCount(1);
});
