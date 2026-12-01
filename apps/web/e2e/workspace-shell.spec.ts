import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";

async function ready(page: import("@playwright/test").Page) {
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
}

test("workspace: writing modes keep editor state and on-demand Agent remembers its preference", async ({
  page,
}) => {
  await gotoEditor(page);
  await ready(page);
  await expect(page.getByTestId("agent-panel")).toBeHidden();
  await expect(
    page.getByTestId("rail-files").locator(".rail-label"),
  ).toBeVisible();
  await expect(
    page.getByTestId("document-tools-button").locator(".rail-label"),
  ).toHaveText("Document tools");
  const content = page.locator('[data-testid="editor"] .cm-content');
  await content.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\nPersistent writing state");
  const editor = await content.elementHandle();

  await page.getByTestId("view-preview").click();
  await expect(content).toBeHidden();
  await expect(page.getByTestId("preview")).toBeVisible();
  await page.getByTestId("view-write").click();
  await expect(content).toBeVisible();
  expect(await editor!.evaluate((el) => el.isConnected)).toBe(true);
  await expect(content).toContainText("Persistent writing state");
  await content.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(content).not.toContainText("Persistent writing state");
  await page.getByTestId("view-split").click();
  await expect(page.getByTestId("preview")).toBeVisible();

  await openAgentPanel(page);
  await page.reload();
  await ready(page);
  await expect(page.getByTestId("agent-panel")).toBeVisible();
  await page.getByTestId("rail-agent").click();
  await page.reload();
  await ready(page);
  await expect(page.getByTestId("agent-panel")).toBeHidden();
});

test("workspace: compact navigator and document-tool drafts survive navigation", async ({
  page,
}) => {
  await gotoEditor(page);
  await ready(page);
  await page.getByTestId("document-tools-button").click();
  const tools = page.getByTestId("document-workbench");
  await tools.locator("summary").first().click();
  const draft = tools.locator('input[name="name"]').first();
  await draft.fill("A retained draft");
  await page.getByTestId("rail-outline").click();
  await expect(tools).toBeHidden();
  await page.getByTestId("document-tools-button").click();
  await expect(draft).toHaveValue("A retained draft");
  await page.getByTestId("navigator-toggle").click();
  await expect(
    page.getByTestId("rail-files").locator(".rail-label"),
  ).toBeHidden();
  await page.reload();
  await ready(page);
  await expect(page.getByTestId("navigator-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("workspace: editor and Agent drafts survive desktop-phone-desktop changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await gotoEditor(page);
  await ready(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\nKeep this editor history");
  await openAgentPanel(page);
  const request = page.getByTestId("agent-request");
  await request.fill("Keep this unsent Agent request");
  const editorInstance = await editor.elementHandle();
  const composerInstance = await request.elementHandle();

  await page.setViewportSize({ width: 320, height: 780 });
  await expect(page.getByTestId("tab-bar")).toBeVisible();
  await page.locator('[data-testid="tab"][data-tab="agent"]').click();
  await expect(request).toBeVisible();
  await expect(request).toHaveValue("Keep this unsent Agent request");
  await page.locator('[data-testid="tab"][data-tab="editor"]').click();
  await expect(editor).toBeVisible();
  await expect(request).toBeHidden();
  await expect(editor).toContainText("Keep this editor history");

  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("tab-bar")).toBeHidden();
  await expect(editor).toBeVisible();
  await expect(request).toBeVisible();
  expect(await editorInstance!.evaluate((element) => element.isConnected)).toBe(
    true,
  );
  expect(
    await composerInstance!.evaluate((element) => element.isConnected),
  ).toBe(true);
  await expect(request).toHaveValue("Keep this unsent Agent request");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).not.toContainText("Keep this editor history");
});

for (const width of [320, 390]) {
  test(`workspace: phone title, local save and Menu stay visible across tabs at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 780 });
    await gotoEditor(page);
    await ready(page);
    // A long title must truncate inside the identity block, not push Menu away.
    await page.getByTestId("project-name").click();
    await page
      .getByTestId("project-name-input")
      .fill("A long project title with several words for a narrow phone");
    await page.getByTestId("project-name-input").press("Enter");
    const editor = page.locator('[data-testid="editor"] .cm-content');
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("\nPhone state");
    const editorHandle = await editor.elementHandle();
    for (const tab of ["files", "preview", "agent", "editor"]) {
      await page.locator(`[data-testid="tab"][data-tab="${tab}"]`).click();
      await expect(page.getByTestId("project-name")).toBeVisible();
      await expect(page.getByTestId("save-state")).toBeVisible();
      await expect(page.getByTestId("palette-button")).toHaveText("☰ Menu");
      const geometry = await page.locator(".shell-top").evaluate((el) => ({
        width: el.clientWidth,
        scrollWidth: el.scrollWidth,
      }));
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
    }
    expect(await editorHandle!.evaluate((el) => el.isConnected)).toBe(true);
    await expect(editor).toContainText("Phone state");
    await expect(
      page.locator('[data-testid="tab"][data-tab="editor"]'),
    ).toHaveText("Write");
    await page.getByTestId("share-button").click();
    await expect(page.getByTestId("share-popover")).toBeVisible();
    await expect(page.getByTestId("share-disclosure")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("palette-button").click();
    await expect(page.getByTestId("command-palette")).toBeVisible();
  });
}
