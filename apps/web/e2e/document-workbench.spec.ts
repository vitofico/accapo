import { openDocumentTools } from "./document-tools.js";
import { expect, test, type Page } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";
async function replaceSource(page: Page, text: string) {
  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
}
async function boot(page: Page, id: string) {
  await gotoEditor(page, { id });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await replaceSource(page, "Revenue was 12 million.");
  await openDocumentTools(page);
  const panel = page.getByTestId("document-workbench");
  await panel.locator(":scope > summary").click();
  return panel;
}
test("living numbers imports, flags stale dependencies and accepts a compiled reviewed refresh", async ({
  page,
}) => {
  const panel = await boot(page, "workbench-numbers");
  const numbers = panel.getByRole("group", {
    name: "Living numbers",
    exact: true,
  });
  await numbers.getByLabel("Import project CSV or JSON").setInputFiles({
    name: "data.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name,revenue\nAnnual,12\n"),
  });
  const form = numbers.getByRole("form", {
    name: "Bind a living number",
    exact: true,
  });
  await form.getByLabel("Value name").fill("Revenue");
  await form
    .getByRole("combobox", { name: "Source project file", exact: true })
    .selectOption("/data.csv");
  await form
    .getByRole("table", { name: "Source values" })
    .getByRole("button", { name: "12", exact: true })
    .click();
  await expect(form.getByLabel("JSON dot path")).toHaveValue("1.revenue");
  await form.getByLabel("Exact linked passage").fill("Revenue was 12 million.");
  await form.getByRole("button", { name: "Bind current value" }).click();
  await expect(numbers).toContainText("Source version retained");
  await openFilesDock(page);
  await page
    .locator('[data-testid="project-file"][data-path="/data.csv"]')
    .click();
  await replaceSource(page, "name,revenue\nAnnual,24\n");
  await page
    .locator('[data-testid="project-file"][data-path="/main.typ"]')
    .click();
  await openDocumentTools(page);
  // The workbench is as it was left, and up to date with the file edited meanwhile.
  await expect(numbers).toContainText("Source changed");
  await numbers
    .getByRole("button", { name: "Preview reviewed refresh" })
    .click();
  await expect(panel).toContainText("Scratch compiled", { timeout: 60_000 });
  await panel.getByTestId("accept").click();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Revenue was 24 million.");
  await expect(numbers).toContainText("Source version retained");
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved");
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openDocumentTools(page);
  await page
    .getByTestId("document-workbench")
    .locator(":scope > summary")
    .click();
  await expect(page.getByTestId("document-workbench")).toContainText(
    "Revenue: 24",
  );
});
test("evidence states, reviewer response export and failed scratch acceptance remain honest", async ({
  page,
}) => {
  const panel = await boot(page, "workbench-reviewer");
  const lens = panel.getByRole("group", { name: "Evidence lens", exact: true });
  const attach = lens.getByRole("form", {
    name: "Attach evidence to a claim",
    exact: true,
  });
  await attach
    .getByLabel("Exact linked passage")
    .fill("Revenue was 12 million.");
  await attach
    .getByRole("combobox", { name: "Source project file", exact: true })
    .selectOption("/main.typ");
  await attach.getByLabel("Exact source excerpt").fill("12 million");
  await attach.getByRole("button", { name: "Attach source version" }).click();
  await expect(lens).toContainText("Passage selected");
  await lens.getByRole("button", { name: "Mark reviewed by me" }).click();
  await expect(lens).toContainText("Reviewed by you");
  const desk = panel.getByRole("group", {
    name: "Reviewer response desk",
    exact: true,
  });
  const form = desk.getByRole("form", {
    name: "Add a reviewer comment",
    exact: true,
  });
  await form
    .getByLabel("Pasted reviewer comment")
    .fill("Please clarify the estimate.");
  await form.getByLabel("Exact linked passage").fill("Revenue was 12 million.");
  await form.getByLabel("Proposed replacement passage").fill("#let broken =");
  await form.getByLabel("Draft response").fill("We clarified the estimate.");
  await form.getByRole("button", { name: "Add reviewer comment" }).click();
  await expect(panel.getByTestId("response-completeness")).toContainText("1 comments still need");
  await panel.getByLabel("Export an explicitly incomplete draft including unanswered comments").check();
  await expect(
    panel.getByLabel("Response letter (copy or download)"),
  ).toHaveValue(/We clarified the estimate/);
  await expect(
    panel.getByRole("link", { name: "Download response letter" }),
  ).toHaveAttribute("download", "reviewer-response.md");
  await desk.getByRole("button", { name: "Review proposed revision" }).click();
  await expect(panel).toContainText("Scratch compile failed", {
    timeout: 60_000,
  });
  await expect(panel.getByTestId("accept")).toBeDisabled();
  await panel
    .getByRole("button", { name: "Reject uncompiled proposal" })
    .click();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Revenue was 12 million.");
});

test("native source export and reviewed import preserve reviewer records", async ({
  page,
}) => {
  const panel = await boot(page, "workbench-native-roundtrip");
  const desk = panel.locator("fieldset").filter({
    has: page.locator("legend", { hasText: "Reviewer response desk" }),
  });
  const form = desk.getByRole("form", {
    name: "Add a reviewer comment",
    exact: true,
  });
  await form
    .getByLabel("Pasted reviewer comment")
    .fill("Explain retained estimate");
  await form.getByLabel("Exact linked passage").fill("Revenue was 12 million.");
  await form
    .getByLabel("Draft response")
    .fill("Retained response with literal $& and $$.");
  await form.getByRole("button", { name: "Add reviewer comment" }).click();
  await expect(desk).toContainText("Explain retained estimate");
  const originalUrl = page.url();
  await page.getByTestId("export-menu-button").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-bundle").click(),
  ]);
  const path = await download.path();
  if (!path) throw new Error("Source bundle download unavailable");
  await page.getByTestId("open-library").click();
  await page.getByTestId("library-import-project").click();
  await page.getByTestId("import-project-file").setInputFiles({
    name: "reviewed-project.tar",
    mimeType: "application/x-tar",
    buffer: await (await import("node:fs/promises")).readFile(path),
  });
  await expect(page.getByTestId("import-project-accept")).toBeEnabled({
    timeout: 30_000,
  });
  // Review is still pending; no new project has opened until the explicit Accept.
  await expect(page.getByTestId("import-project-report")).toContainText(
    "workbench.json",
  );
  await page.getByTestId("import-project-accept").click();
  await expect(page).not.toHaveURL(originalUrl);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openDocumentTools(page);
  await page
    .getByTestId("document-workbench")
    .locator(":scope > summary")
    .click();
  await expect(page.getByTestId("document-workbench")).toContainText(
    "Explain retained estimate",
  );
  await page.getByTestId("document-workbench").getByLabel("Export an explicitly incomplete draft including unanswered comments").check();
  await expect(
    page
      .getByTestId("document-workbench")
      .getByLabel("Response letter (copy or download)"),
  ).toHaveValue(/Retained response with literal \$& and \$\$\./);
});

test("reviewer and evidence work survives filters, removal, relinking and a switch to another file", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  const panel = await boot(page, "workbench-keeps-work");
  const group = (name: string) => panel.getByRole("group", { name, exact: true });
  const numbers = group("Living numbers");
  const lens = group("Evidence lens");
  const desk = group("Reviewer response desk");
  const passage = "Revenue was 12 million.";
  await numbers.getByLabel("Import project CSV or JSON").setInputFiles({
    name: "data.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name;revenue\nAnnual;12\n"),
  });
  await expect(panel.getByRole("status").first()).toHaveText("Data file imported into this project.");

  const bind = numbers.getByRole("form", { name: "Bind a living number", exact: true });
  await bind.getByLabel("Value name").fill("Revenue");
  await bind
    .getByRole("combobox", { name: "Source project file", exact: true })
    .selectOption("/data.csv");
  await bind.getByLabel("JSON dot path").fill("1.revenue");
  await bind.getByLabel("Exact linked passage").fill(passage);
  await bind.getByRole("button", { name: "Bind current value" }).click();
  const binding = numbers.getByRole("article");
  await expect(binding).toContainText("Source version retained");

  // Relinking only the passage keeps the source and its excerpt.
  const attach = lens.getByRole("form", { name: "Attach evidence to a claim", exact: true });
  await attach.getByLabel("Exact linked passage").fill(passage);
  await attach
    .getByRole("combobox", { name: "Source project file", exact: true })
    .selectOption("/data.csv");
  await attach.getByLabel("Exact source excerpt").fill("Annual;12");
  await attach.getByRole("button", { name: "Attach source version" }).click();
  const evidence = lens.getByRole("article");
  await evidence.getByText("Relink to current document or source").click();
  const relink = evidence.getByRole("form", { name: "Relink document passage" });
  await expect(relink.getByLabel("Current source project file")).toHaveValue("/data.csv");
  await relink.getByLabel("Replacement exact passage").fill("Revenue was 12");
  await relink.getByRole("button", { name: "Save explicit relink" }).click();
  await expect(evidence).toContainText("/main.typ ← /data.csv");
  await expect(evidence.getByRole("blockquote")).toHaveText(["Revenue was 12", "Annual;12"]);

  const add = desk.getByRole("form", { name: "Add a reviewer comment", exact: true });
  await add.getByLabel("Pasted reviewer comment").fill("Please clarify.");
  await add.getByLabel("Exact linked passage").fill(passage);
  await add.getByRole("button", { name: "Add reviewer comment" }).click();
  const comment = desk.getByTestId("reviewer-queue-item");
  await expect(comment).toContainText("Save a proposed replacement to review it");

  // A typed response is still there after the comment left the list.
  const response = comment.getByLabel("Draft response");
  await response.fill("A long unsaved response.");
  await desk.getByLabel("Response status").selectOption("declined");
  await expect(comment).toHaveCount(0);
  await desk.getByLabel("Response status").selectOption("open");
  await expect(response).toHaveValue("A long unsaved response.");
  await comment.getByRole("button", { name: "Save response draft" }).click();
  await expect(comment.getByRole("button", { name: "Save response draft" })).toBeVisible();

  await comment.getByRole("button", { name: "Remove comment" }).click();
  await expect(comment).toHaveCount(0);
  const undo = panel.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeFocused();
  await expect(undo).toBeInViewport();
  await undo.click();
  await expect(undo).toHaveCount(0);
  await expect(response).toHaveValue("A long unsaved response.");
  await expect(comment).toBeFocused();
  await response.fill("A second unsaved response.");

  // From another file, the record names its own file and opens it for review.
  await openFilesDock(page);
  await page.getByTestId("new-file-path").fill("/other.typ");
  await page.getByTestId("add-file").click();
  await expect(page.locator('[data-testid="editor"] .cm-content')).not.toContainText(passage);
  await openDocumentTools(page);
  await panel.locator(":scope > summary").click();
  await expect(binding.getByRole("button", { name: "Preview reviewed refresh" })).toHaveCount(0);
  await binding.getByRole("button", { name: "Open /main.typ to review" }).click();
  await expect(page.locator('[data-testid="editor"] .cm-content')).toContainText(passage);
  await expect(binding).toBeFocused();
  await expect(response).toHaveValue("A second unsaved response.");

  // A failure far down the panel is announced where the reader is.
  await replaceSource(page, "Revenue was unclear.");
  await expect(binding).toContainText("Passage changed or ambiguous");
  await binding.getByRole("button", { name: "Preview reviewed refresh" }).click();
  const alert = panel.locator(":scope > .document-workbench-message").getByRole("alert");
  await expect(alert).not.toBeEmpty();
  await expect(alert).toBeInViewport({ ratio: 1 });
});
