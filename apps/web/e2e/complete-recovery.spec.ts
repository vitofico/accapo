import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  gotoEditor,
  suppressCoachOverlay,
  skipDemoSeed,
} from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";

async function replaceSource(
  page: import("@playwright/test").Page,
  text: string,
) {
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
}
async function saveVersion(
  page: import("@playwright/test").Page,
  name: string,
) {
  await chooseWorkspaceAction(page, "version-history");
  await page.getByTestId("save-version-name").fill(name);
  await page.getByTestId("save-version").click();
  await expect(
    page.getByTestId("history-version").filter({ hasText: name }),
  ).toBeVisible();
  await page
    .getByTestId("history-overlay")
    .getByRole("button", { name: "Close", exact: true })
    .click();
}

test("restoring a milestone saves a pre-restore version and Undo survives closing History", async ({
  page,
}) => {
  await gotoEditor(page);
  await replaceSource(page, "= First manuscript\nBefore edits.");
  await saveVersion(page, "First milestone");
  await replaceSource(page, "= Fresh manuscript\nUnversioned work.");
  await chooseWorkspaceAction(page, "version-history");
  await page
    .getByRole("button", { name: "Restore First milestone", exact: true })
    .click();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("First manuscript");
  await expect(page.getByTestId("history-overlay")).toHaveCount(0);
  await page.getByTestId("undo-version-restore").click();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Fresh manuscript");
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Unversioned work.");
});

test("named history backup imports into a fresh browser and verification leaves live source alone", async ({
  page,
  browser,
}) => {
  await gotoEditor(page);
  for (const number of [1, 2, 3]) {
    await replaceSource(page, `= Milestone ${number}\nDocument body.`);
    await saveVersion(page, `Named milestone ${number}`);
  }
  await chooseWorkspaceAction(page, "verify-recovery-backup");
  await expect(page.getByText(/Tested a temporary backup of this project. Nothing was downloaded/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Milestone 3");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    chooseWorkspaceAction(page, "export-history-backup"),
  ]);
  const bytes = await readFile((await download.path())!);
  const fresh = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const other = await fresh.newPage();
    await suppressCoachOverlay(other);
    await skipDemoSeed(other);
    await other.goto("/");
    await other.getByTestId("library-import-project").click();
    await other
      .getByTestId("import-project-file")
      .setInputFiles({
        name: "history.tar",
        mimeType: "application/x-tar",
        buffer: bytes,
      });
    await expect(other.getByTestId("import-history-summary")).toContainText(
      "3 named versions",
    );
    await other.getByTestId("import-project-accept").click();
    await expect(
      other.locator('[data-testid="editor"] .cm-content'),
    ).toContainText("Milestone 3");
    await chooseWorkspaceAction(other, "version-history");
    for (const number of [1, 2, 3])
      await expect(
        other
          .getByTestId("history-version")
          .filter({ hasText: `Named milestone ${number}` }),
      ).toBeVisible();
    await other
      .getByRole("button", { name: "Restore Named milestone 1", exact: true })
      .click();
    await expect(
      other.locator('[data-testid="editor"] .cm-content'),
    ).toContainText("Milestone 1");
  } finally {
    await fresh.close();
  }
});
