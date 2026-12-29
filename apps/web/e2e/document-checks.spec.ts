import { openDocumentTools } from "./document-tools.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";
import { expect, test, type Page } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
async function replaceSource(page: Page, source: string) {
  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(source);
}
test("before-send distinguishes fresh SVG checks from failed current source", async ({
  page,
}) => {
  await gotoEditor(page, { id: "before-send" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openDocumentTools(page);
  const panel = page.getByTestId("before-send");
  await panel.locator(":scope > summary").click();
  // The field can be emptied and retyped; leaving it applies the limits.
  const pages = panel.getByLabel("Maximum pages");
  await pages.fill("");
  await expect(pages).toHaveValue("");
  await pages.pressSequentially("30");
  await pages.blur();
  await expect(pages).toHaveValue("30");
  await pages.fill("0");
  await pages.blur();
  await expect(pages).toHaveValue("1");
  await replaceSource(page, "TODO: verify 12 kg.");
  await expect(panel).toContainText("failed: Editorial markers", {
    timeout: 60_000,
  });
  await replaceSource(page, "#unknown-function(");
  await expect(panel).toContainText("unavailable: SVG page cap");
  await expect(panel).not.toContainText("passed:");
});
test("layout auditions compile previews, enforce changed cap and reject stale edits", async ({
  page,
}) => {
  await gotoEditor(page, { id: "layout-auditions" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await replaceSource(
    page,
    "#set text(size: 12pt)\nFirst page.\n#pagebreak()\nSecond page.",
  );
  await openDocumentTools(page);
  const panel = page.getByTestId("layout-auditions");
  await panel.locator(":scope > summary").click();
  await panel.getByLabel("Center margin (mm)").fill("22");
  await panel
    .getByRole("button", { name: "Compile layout auditions", exact: true })
    .click();
  await expect(
    panel.getByRole("button", { name: "Review 17 mm margins" }),
  ).toBeEnabled({ timeout: 60_000 });
  await expect(panel.locator("svg")).toHaveCount(3);
  await panel.getByRole("button", { name: "Review 17 mm margins" }).click();
  await panel.getByLabel("Candidate page cap").fill("1");
  await panel.getByTestId("accept").click();
  await expect(panel).toContainText("no longer satisfies");
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).not.toContainText("margin: 17mm");
  await panel.getByLabel("Candidate page cap").fill("10");
  await replaceSource(page, "Concurrent human wording.");
  await expect(panel).toContainText("Project input changed");
  await expect(panel.getByTestId("accept")).toBeDisabled();
});
test("layout audition acceptance uses the normal reviewed source edit", async ({
  page,
}) => {
  await gotoEditor(page, { id: "layout-accept" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await replaceSource(page, "A statement of 12 kg.");
  await openDocumentTools(page);
  const panel = page.getByTestId("layout-auditions");
  await panel.locator(":scope > summary").click();
  await panel
    .getByRole("button", { name: "Compile layout auditions", exact: true })
    .click();
  await panel
    .getByRole("button", { name: "Review 15 mm margins" })
    .click({ timeout: 60_000 });
  await expect(panel.getByTestId("meaning-changes")).toBeVisible();
  await panel.getByTestId("accept").click();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("#set page(margin: 15mm)");
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("A statement of 12 kg.");
});

test("failed layout scratch compiles cannot be selected or accepted", async ({
  page,
}) => {
  await gotoEditor(page, { id: "layout-failed" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await replaceSource(page, "#missing-function()");
  await openDocumentTools(page);
  const panel = page.getByTestId("layout-auditions");
  await panel.locator(":scope > summary").click();
  await panel
    .getByRole("button", { name: "Compile layout auditions", exact: true })
    .click();
  await expect(panel.getByText("Compile failed", { exact: true })).toHaveCount(
    3,
    { timeout: 60_000 },
  );
  await expect(
    panel.getByRole("button", { name: "Review 15 mm margins" }),
  ).toBeDisabled();
  await expect(panel.getByTestId("accept")).toHaveCount(0);
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("#missing-function()");
});

test("saved submission profile inspects the exact exported PDF after reopening", async ({
  page,
}) => {
  await gotoEditor(page, { id: "saved-pdf-submission" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await replaceSource(
    page,
    '#set page(paper: "a4")\nFirst page.\n#pagebreak()\n#set page(paper: "us-letter")\nSecond page.',
  );
  await openDocumentTools(page);
  const panel = page.getByTestId("before-send");
  await panel.locator(":scope > summary").click();
  await panel.getByLabel("Maximum pages").fill("1");
  await panel.getByLabel("Paper size", { exact: true }).selectOption("a4");
  await panel
    .getByRole("button", { name: "Save submission profile", exact: true })
    .click();
  await expect(panel).toContainText("Submission profile saved");
  await expect(page.getByTestId("save-state")).toContainText(/Saved/);
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openDocumentTools(page);
  await panel.locator(":scope > summary").click();
  await expect(panel.getByLabel("Maximum pages")).toHaveValue("1");
  await expect(panel.getByLabel("Paper size", { exact: true })).toHaveValue(
    "a4",
  );
  const downloaded = page.waitForEvent("download");
  await panel
    .getByRole("button", { name: "Inspect and download PDF", exact: true })
    .click();
  await downloaded;
  const checks = panel.getByRole("list", { name: "Exported PDF checks" });
  await expect(checks).toContainText("failed: PDF page cap");
  await expect(checks).toContainText("failed: PDF paper size");
  await expect(checks).toContainText("Pages: 2");
  await expect(checks).toContainText("passed: PDF embedded font streams");
  await expect(checks).toContainText("unavailable: PDF accessibility");
});

test("a PDF inspected while the tools are closed is not downloaded once the document has changed", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/pdf-inspect.worker-*.js", async (route) => {
    await held;
    await route.continue();
  });
  await gotoEditor(page, { id: "closed-pdf-inspection" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openDocumentTools(page);
  const panel = page.getByTestId("before-send");
  await panel.locator(":scope > summary").click();
  let downloads = 0;
  page.on("download", () => downloads++);
  const parser = page.waitForRequest("**/pdf-inspect.worker-*.js");
  await panel.getByRole("button", { name: "Inspect and download PDF", exact: true }).click();
  await parser;
  await chooseWorkspaceAction(page, "outline");
  await expect(panel).toBeHidden();
  await replaceSource(page, "Another document.");
  await expect(page.locator('[data-testid="editor"] .cm-content')).toHaveText("Another document.");
  release();
  // Checked while still closed: opening the tools would bring them up to date.
  await expect(panel.getByText("changed during inspection")).toHaveCount(1);
  await expect(panel).toBeHidden();
  expect(downloads).toBe(0);
});
