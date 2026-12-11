import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

// Native picker, no Chromium-only synthetic ClipboardEvent/DataTransfer.
test("an uploaded asset and its source survive a reload on every engine", async ({
  page,
}) => {
  await gotoEditor(page, { id: "cross-browser-binary" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openFilesDock(page);
  await page.getByTestId("upload-binary-input").setInputFiles({
    name: "cross.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await expect(
    page.locator('[data-testid="project-binary-file"][data-path="/cross.png"]'),
  ).toBeVisible();
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    '= Cross-browser recovery\n\n#image("/cross.png", width: 1cm)',
  );
  await expect(
    page.locator('[data-testid="preview"] image').first(),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.reload();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Cross-browser recovery");
  await expect(
    page.locator('[data-testid="preview"] image').first(),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("status")).not.toContainText("error");
});
