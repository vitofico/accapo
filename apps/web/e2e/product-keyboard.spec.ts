import { test, expect, type FileChooser } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";

test("project import chooser works by keyboard and restores dialog focus", async ({
  page,
}) => {
  // Enable browser interception before the focus journey. Installing it at
  // the same time as Enter can miss the native picker on a busy runner.
  const picks: FileChooser[] = [];
  page.on("filechooser", (picker) => picks.push(picker));
  await page.goto("/library");
  const trigger = page.getByTestId("library-import-project");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const chooser = page.getByTestId("import-project-pick");
  const close = page
    .getByTestId("project-import-panel")
    .getByRole("button", { name: "Close", exact: true });
  await expect(chooser).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(chooser).toBeFocused();
  expect(picks).toHaveLength(0);
  await page.keyboard.press("Enter");
  await expect.poll(() => picks.length).toBe(1);
  await picks[0]!.setFiles([]);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("project-import-panel")).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("mention and slash suggestions activate by keyboard without sending", async ({
  page,
}) => {
  await gotoEditor(page);
  // Hydration can replace the file-keyed agent panel; start after the project
  // is ready, as the existing mention journey does.
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openAgentPanel(page);
  const request = page.getByTestId("agent-request");
  await request.fill("summarize @");
  await page.getByTestId("agent-mention-option-/main.typ").focus();
  await page.keyboard.press("Enter");
  await expect(request).toHaveValue("summarize @/main.typ ");
  await request.fill("/proofread");
  await page.getByTestId("agent-slash-option-proofread").focus();
  await page.keyboard.press("Space");
  await expect(request).toHaveValue(/^Proofread/);
  await expect(page.getByTestId("agent-stop")).toHaveCount(0);
  await expect(page.getByTestId("diff-review")).toHaveCount(0);
});
