import { test, expect, type Page } from "@playwright/test";
import { skipDemoSeed, suppressCoachOverlay } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

async function start(page: Page) {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/library");
  await page.getByTestId("library-new-project").click();
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.insertText("Workshop notes");
  await expect(editor).toContainText("Workshop notes");
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
  return editor;
}

async function action(page: Page, name: string) {
  await page.getByTestId("project-menu").first().click();
  await page.getByRole("button", { name, exact: true }).click();
}

test("duplicate keeps the saved source and image under an independent project ID", async ({
  page,
}) => {
  const editor = await start(page);
  const original = page.url();
  await openFilesDock(page);
  await page.getByTestId("upload-binary-input").setInputFiles({
    name: "example.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  const image = page.locator(
    '[data-testid="project-binary-file"][data-path="/example.png"]',
  );
  await expect(image).toBeVisible();
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.getByTestId("open-library").click();
  await action(page, "Duplicate…");
  await page.getByLabel("New project name").fill("Independent copy");
  await page.getByRole("button", { name: "Create copy" }).click();
  await expect(page.getByTestId("project-name")).toHaveText("Independent copy");
  expect(page.url()).not.toBe(original);
  const copyId = new URL(page.url()).pathname.split("/").pop()!;
  expect(
    await page.evaluate(() =>
      JSON.parse(
        localStorage.getItem("galley.serverCopy.recoveredLocal.v1") ?? "[]",
      ),
    ),
  ).toContain(copyId);
  await page.reload();
  await expect(editor).toContainText("Workshop notes");
  await openFilesDock(page);
  await expect(image).toBeVisible();
  await page.getByTestId("open-library").click();
  await expect(page.getByTestId("project-card")).toHaveCount(2);
});

test("project commands offer local details, history, private template review, export and explicit sharing", async ({
  page,
}) => {
  await start(page);
  await page.getByTestId("open-library").click();
  const modal = page.locator("dialog.library-project-action");
  await action(page, "Project details");
  await expect(modal).toContainText("/main.typ");
  await page.keyboard.press("Escape");
  await action(page, "Version history");
  await expect(modal).toContainText("Versions saved in this browser");
  await page.keyboard.press("Escape");
  await action(page, "Save as template…");
  await expect(modal.getByLabel("Main source for new copies")).toHaveValue(
    /Workshop notes/,
  );
  await modal.getByLabel("Template name").fill("Reusable workshop");
  await modal
    .getByRole("button", { name: "Check included files locally" })
    .click();
  await modal
    .getByRole("button", { name: "Save reviewed template" })
    .click({ timeout: 30000 });
  await expect(modal).toContainText("Saved to Private templates");
  await page.keyboard.press("Escape");
  await action(page, "Export…");
  const download = page.waitForEvent("download");
  await modal.getByRole("button", { name: "Download backup" }).click();
  expect((await download).suggestedFilename()).toMatch(/-backup\.tar$/);
  await action(page, "Share…");
  await expect(page.getByTestId("share-button")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.getByTestId("share-link")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("share-button")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});
