import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";

/**
 * #H7 — the narrow pane TabBar is a real WAI-ARIA tablist: roving `tabIndex`
 * puts only the active tab in the tab order, Left/Right/Home/End move focus
 * across the tabs (manual activation — focus moves without switching the pane),
 * and each tab `aria-controls` the live `tab-panel` (a `role="tabpanel"`).
 *
 * Before H7 the tabs declared `role="tab"` + roving tabIndex but wired NO
 * arrow-key handler, so a keyboard user landed on the active tab and was stuck.
 */
test("narrow TabBar: arrow keys move focus across tabs; tabs control the tabpanel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 820 });
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await expect(page.getByTestId("tab-bar")).toBeVisible();

  // The active pane tab owns tabIndex 0 (the others are -1 — roving tabindex).
  const editorTab = page.locator('[data-testid="tab"][data-tab="editor"]');
  await expect(editorTab).toHaveAttribute("aria-selected", "true");
  await expect(editorTab).toHaveAttribute("tabindex", "0");
  await expect(
    page.locator('[data-testid="tab"][data-tab="preview"]'),
  ).toHaveAttribute("tabindex", "-1");

  // Each tab controls the shared tabpanel, which is a real role="tabpanel".
  await expect(editorTab).toHaveAttribute("aria-controls", "tab-panel");
  const panel = page.getByTestId("tab-panel");
  await expect(panel).toHaveAttribute("role", "tabpanel");
  await expect(panel).toHaveAttribute("aria-labelledby", "tab-editor");

  // Focus the active tab, then walk with the arrow keys. Activation is manual:
  // focus moves but the selected pane (and the tabpanel content) does NOT change.
  await editorTab.focus();
  const focusedTab = () =>
    page.evaluate(() => document.activeElement?.getAttribute("data-tab") ?? null);

  await page.keyboard.press("ArrowRight");
  expect(await focusedTab()).toBe("preview");
  await expect(editorTab).toHaveAttribute("aria-selected", "true"); // unchanged

  await page.keyboard.press("End");
  expect(await focusedTab()).toBe("agent");

  await page.keyboard.press("ArrowRight"); // wraps past the end → first
  expect(await focusedTab()).toBe("editor");

  await page.keyboard.press("Home");
  expect(await focusedTab()).toBe("editor");

  await page.keyboard.press("ArrowLeft"); // wraps before the start → last
  expect(await focusedTab()).toBe("agent");
});

test("Insert catalog supports search, arrow navigation, activation and return", async ({ page }) => {
  await gotoEditor(page);
  await page.getByTestId("browse-insert").click();
  const search = page.getByRole("searchbox", { name: "Search tools" });
  await expect(search).toBeFocused();
  await search.fill("diagram");
  await search.press("ArrowDown");
  await expect(page.getByTestId("figure-button")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("figure-description")).toBeFocused();
  await page.getByRole("button", {name: "All insert tools"}).click();
  await expect(search).toBeFocused();
  await search.press("ArrowUp");
  await expect(page.locator(".tool-action").last()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".tool-action").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("insert-dock")).toBeHidden();
});

test("citation tabs: arrow keys move focus and each tab controls the visible panel", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await chooseWorkspaceAction(page, "insert-tools");
  await page.getByTestId("add-citation").click();
  const paste = page.getByTestId("citation-mode-paste");
  const search = page.getByTestId("citation-mode-search");
  await expect(page.getByTestId("citation-input")).toBeFocused();
  await paste.focus();
  await page.keyboard.press("ArrowRight");
  await expect(search).toBeFocused();
  await expect(paste).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tabpanel", { name: "Search" })).toBeVisible();
  await expect(search).toHaveAttribute("tabindex", "0");

  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const library = page.getByTestId("citation-mode-library");
  const panel = page.getByRole("tabpanel", { name: "Import library" });
  await expect(panel).toBeVisible();
  await expect(panel).toHaveId((await library.getAttribute("aria-controls"))!);
  await library.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("citation-mode-dedup")).toBeFocused();
  // Where a library comes from is a choice, not another row of tabs.
  await page.getByTestId("citation-library-source-zotero").click();
  await expect(page.getByTestId("citation-library-source-zotero")).toHaveAttribute("aria-pressed", "true");
});
