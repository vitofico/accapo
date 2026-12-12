import { expect, test } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";

test("changing the pasted passage invalidates the previous import review", async ({
  page,
}) => {
  await gotoEditor(page);
  await chooseWorkspaceAction(page, "generate-figure");
  await page.getByTestId("import-button").click();
  const passage = page.getByTestId("import-input");
  await passage.fill("# Original");
  await page.getByTestId("import-convert").click();
  const panel = page.getByTestId("import-panel");
  await expect(panel.getByTestId("diff-review")).toBeVisible();
  await passage.fill("# Revised");
  await expect(panel.getByTestId("diff-review")).toHaveCount(0);
  await expect(panel.getByTestId("accept")).toHaveCount(0);
  await page.getByTestId("import-convert").click();
  await expect(panel.getByTestId("diff-review")).toContainText("Revised");
});

test("inserting a reviewed citation keeps the following punctuation", async ({
  page,
}) => {
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  // CodeMirror owns its selection. A native fill can leave the starter
  // document after this line and send the next End to the wrong paragraph.
  const source = "We follow the earlier method .";
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(source);
  await expect(editor.locator(".cm-line")).toHaveText([source]);
  await editor.press("ControlOrMeta+End");
  await editor.press("ArrowLeft");
  await chooseWorkspaceAction(page, "generate-figure");
  await page.getByTestId("add-citation").click();
  await page
    .getByTestId("citation-input")
    .fill(
      "@article{sample, title={Earlier method}, author={Liu, Ada}, year={2018}}",
    );
  await page.getByTestId("citation-resolve").click();
  await expect(page.getByTestId("citation-result")).toBeVisible();
  const key = await page.getByTestId("citation-key").textContent();
  await page.getByTestId("citation-panel").getByTestId("accept").click();
  await expect(editor).toContainText("earlier method @" + key + ".");
});

test("reader jumps reach physical pages and discarded page drafts reset", async ({
  page,
}) => {
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.fill(
    Array.from(
      { length: 15 },
      (_, i) => "= Chapter " + (i + 1) + "\n\nBody text.",
    ).join("\n#pagebreak()\n"),
  );
  await expect(page.getByTestId("status")).toHaveText(/15 page\(s\)/, {
    timeout: 60_000,
  });
  await page.getByTestId("view-preview").click();
  const jump = page.getByRole("spinbutton", { name: "Jump to page" });
  await jump.fill("3");
  await jump.press("Enter");
  await expect(jump).toHaveValue("3");
  await jump.fill("8");
  await jump.press("Escape");
  await expect(jump).toHaveValue("3");
  await page.getByRole("button", { name: "Text reader", exact: true }).click();
  await expect(page.locator("[data-reader-page]")).toHaveCount(15);
  await jump.fill("4");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(page.locator('[data-reader-page="4"]')).toBeInViewport();
  await expect(jump).toHaveValue("4");
});
