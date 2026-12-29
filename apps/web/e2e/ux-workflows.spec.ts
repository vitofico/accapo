import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

test("Undo survives A → B → A and remains file-scoped", async ({ page }) => {
  await page.goto("/?seed=einstein");
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openFilesDock(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\n// LOCAL_A_SESSION_UNDO");
  await page
    .locator('[data-testid="project-file"][data-path="/relativity.typ"]')
    .click();
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\n// LOCAL_B_SESSION_UNDO");
  await page
    .locator('[data-testid="project-file"][data-path="/main.typ"]')
    .click();
  await expect(editor).toContainText("LOCAL_A_SESSION_UNDO");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).not.toContainText("LOCAL_A_SESSION_UNDO");
  await page
    .locator('[data-testid="project-file"][data-path="/relativity.typ"]')
    .click();
  await expect(editor).toContainText("LOCAL_B_SESSION_UNDO");
});

test("phone practice is offline, disposable and rejectable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await page.getByTestId("palette-button").click();
  await page
    .getByTestId("command-palette-input")
    .fill("Practice the writing loop");
  await page.getByTestId("command-palette-item").first().click();
  const practice = page.getByRole("dialog", {
    name: "Try your first writing loop",
  });
  await expect(practice).toBeVisible();
  await page.context().setOffline(true);
  await practice.getByRole("button", { name: "3. agent", exact: true }).click();
  await practice.getByRole("button", { name: /Simulate/ }).click();
  await expect(practice.getByTestId("diff-review")).toBeVisible();
  await practice.getByTestId("reject").click();
  await expect(practice.getByRole("status")).toContainText(
    "Your original practice text is unchanged",
  );
  await expect(practice.getByRole("textbox")).toHaveValue(
    /very short practice document/,
  );
  await practice.getByRole("button", { name: "Close practice" }).click();
  await expect(practice).toHaveCount(0);
});

test("keyboard suggestions insert mentions and actions without sending", async ({
  page,
}) => {
  await gotoEditor(page);
  await openAgentPanel(page);
  const composer = page.getByTestId("agent-request");
  await composer.fill("Summarize @");
  await expect(page.getByTestId("agent-mention-suggestions")).toBeVisible();
  await composer.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    isComposing: true,
  });
  await expect(composer).toHaveValue("Summarize @");
  await expect(page.getByTestId("agent-stop")).toHaveCount(0);
  await composer.press("ArrowDown");
  await composer.press("Enter");
  await expect(composer).toHaveValue(/Summarize @\/main.typ /);
  await expect(page.getByTestId("agent-stop")).toHaveCount(0);
  await composer.fill("/shorten");
  await composer.press("Enter");
  await expect(composer).toHaveValue(/Tighten this text/);
  await expect(page.getByTestId("agent-stop")).toHaveCount(0);
  await composer.fill("@");
  await composer.press("Escape");
  await expect(page.getByTestId("agent-mention-suggestions")).toHaveCount(0);
});

test("manual preview zoom survives a pane resize", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.addInitScript(() => {
    localStorage.setItem("galley.preview.zoom", "150");
    localStorage.setItem("galley.preview.zoomMode", "manual");
  });
  await page.goto("/?seed=einstein");
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await expect(page.getByTestId("preview-zoom-level")).toHaveText("150%");
  await openFilesDock(page);
  await page.setViewportSize({ width: 1200, height: 1000 });
  await expect(page.getByTestId("preview-zoom-level")).toHaveText("150%");
  await expect(
    page.getByRole("button", { name: "Fit width", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("page forty remains navigable through resize and an unused chapter edit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.fill(
    "#set page(width: 200pt, height: 280pt, margin: 20pt)\n" +
      Array.from(
        { length: 100 },
        (_, index) =>
          `= Page ${index + 1}\nDistinctive paragraph ${index + 1}.`,
      ).join("\n#pagebreak()\n"),
  );
  await expect(page.getByTestId("status")).toHaveText(/100 page\(s\)/, {
    timeout: 60_000,
  });
  await page.getByTestId("view-preview").click();
  const jump = page.getByRole("spinbutton", { name: "Jump to page" });
  await jump.fill("40");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(jump).toHaveValue("40");
  await expect(
    page.locator(
      '[data-testid="virtual-preview-pages"] [data-page-number="40"]',
    ),
  ).toBeInViewport();

  // A scroll updates the physical page but leaves an active draft alone.
  await jump.fill("62");
  await page.getByTestId("preview").evaluate((pane) => {
    pane.scrollTo({ top: 0, behavior: "instant" });
  });
  await expect(page.getByRole("button", { name: "Previous page" })).toBeDisabled();
  await expect(jump).toHaveValue("62");
  await jump.press("Escape");
  await expect(jump).toHaveValue("1");
  await jump.fill("40");
  await jump.press("Enter");
  await expect(page.locator('[data-testid="virtual-preview-pages"] [data-page-number="40"]')).toBeInViewport();

  await page.setViewportSize({ width: 1250, height: 900 });
  await expect(jump).toHaveValue("40");
  await openFilesDock(page);
  await page.getByTestId("new-file-path").fill("/notes.typ");
  await page.getByTestId("add-file").click();
  await page.getByTestId("view-write").click();
  const pageForty = page.locator(
    '[data-testid="virtual-preview-pages"] [data-page-number="40"]',
  );
  // The hidden pane has no width, so it loses its scroll position.
  const scrollTop = () =>
    page.getByTestId("preview").evaluate((pane) => pane.scrollTop);
  await expect.poll(scrollTop).toBeLessThan(100);
  await editor.fill("An unused chapter note.");
  // Come back only after the edit has compiled, when no new page redraws the pane.
  await page.waitForTimeout(3000);
  await page.getByTestId("view-preview").click();
  await expect(jump).toHaveValue("40");
  await expect(pageForty).toBeInViewport();
});

test("template choices have one tab stop and arrows select them", async ({
  page,
}) => {
  await page.goto("/library");
  await page.getByTestId("library-new-from-template").click();
  const first = page.getByTestId("template-card").first();
  await first.focus();
  await first.press("ArrowRight");
  const second = page.getByTestId("template-card").nth(1);
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute("aria-checked", "true");
  await expect(first).toHaveAttribute("tabindex", "-1");
  await second.press("Escape");
  await expect(page.getByTestId("library-new-from-template")).toBeFocused();
});

test("evaluated generated headings and table cells are accessible without source markup", async ({ page }) => {
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.fill('#heading(level: 1)[Generated title]\n\nReadable paragraph.\n\n#table(columns: 2, table.header([Name], [Value]), [A], [42])');
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await page.getByTestId("view-preview").click();
  await page.getByRole("button", { name: "Text reader", exact: true }).click();
  const reader = page.getByRole("article", { name: "Selectable rendered text" });
  await expect(reader.getByRole("heading", { name: "Generated title", exact: true })).toBeVisible();
  await expect(reader.getByRole("columnheader", { name: "Name", exact: true })).toBeVisible();
  await expect(reader.getByRole("cell", { name: "42", exact: true })).toBeVisible();
  await openFilesDock(page);
  await page.getByTestId("contents-drawer").getByRole("button", { name: "Outline", exact: true }).click();
  await expect(page.getByTestId("doc-outline")).toContainText("Evaluated document headings");
  await expect(page.getByTestId("doc-outline-item")).toHaveCount(1);
  await expect(page.getByTestId("doc-outline-item")).toContainText("Generated title");
});
