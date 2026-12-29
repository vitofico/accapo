import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

/**
 * #15 agent-pane @-mention file context — typing `@` in the composer offers the
 * project's files; picking one inserts its canonical path so the run can attach
 * that file's content. The project shell (default `/`) wires the `mentionFiles`
 * seam; the single-file shell does not (so it stays byte-for-byte unchanged).
 *
 * We assert the picker UX here (appears, filters, inserts, closes); the request
 * augmentation itself is covered by the pure agent-mentions unit tests.
 */

test("@-mention: typing @ offers project files and picking one inserts its path", async ({
  page,
}) => {
  await gotoEditor(page);
  await openAgentPanel(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  const composer = page.getByTestId("agent-request");
  const list = page.getByTestId("agent-mention-suggestions");

  // A plain prompt offers nothing.
  await composer.fill("just edit it");
  await expect(list).toBeHidden();

  // An open `@` token surfaces the project's files (the blank starter has main.typ).
  await composer.fill("summarize @");
  await expect(list).toBeVisible();
  const option = page.getByTestId("agent-mention-option-/main.typ");
  await expect(option).toBeVisible();
  // The listbox owns options only, so screen readers can announce the position.
  await expect(list.getByRole("listitem")).toHaveCount(0);

  // Picking a file inserts its canonical path + a trailing space, which closes the
  // mention (the list hides again). The composer keeps the user's raw prompt.
  await option.click();
  await expect(composer).toHaveValue("summarize @/main.typ ");
  await expect(list).toBeHidden();
});

test("@-mention: a picked file joins the context, and stays with the draft in another file", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await openFilesDock(page);
  await page.getByTestId("new-file-path").fill("/other.typ");
  await page.getByTestId("new-file-path").press("Enter");
  const file = (path: string) => page.locator(`[data-testid="project-file"][data-path="${path}"]`);
  await expect(file("/other.typ")).toBeVisible();
  await file("/main.typ").click();
  await openAgentPanel(page);

  const composer = page.getByTestId("agent-request");
  await composer.fill("compare @oth");
  const option = page.getByTestId("agent-mention-option-/other.typ");
  await expect(option).toContainText("not in context");
  await option.click();
  const added = page.getByTestId("agent-context-files");
  await expect(added).toContainText("/other.typ");

  // The panel is replaced with the file, and what was written in it stays.
  await openFilesDock(page);
  await file("/other.typ").click();
  await expect(page.getByTestId("agent-target")).toContainText("/other.typ");
  await expect(composer).toHaveValue("compare @/other.typ ");
  await openFilesDock(page);
  await file("/main.typ").click();
  await expect(page.getByTestId("agent-target")).toContainText("/main.typ");
  await expect(added).toContainText("/other.typ");
  await added.getByRole("button", { name: "Remove /other.typ from the context" }).click();
  await expect(added).toHaveCount(0);
});
