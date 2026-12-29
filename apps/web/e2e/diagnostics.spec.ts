import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/**
 * Roadmap #11.4 acceptance e2e: compiler diagnostics are surfaced IN the editor
 * (gutter marker + squiggly underline) and the diagnostics list is click-to-jump.
 * Wires the WS-2 mechanism that the shells activate (the coordinator sweep).
 */
test("in-editor diagnostics: a marker appears and a list item jumps to source", async ({
  page,
}) => {
  await gotoEditor(page);

  // Wait for the WASM compiler to be ready.
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  // Reference an undefined variable in markup — Typst reports a LOCATED (non-empty
  // span) "unknown variable" error on the identifier, so it paints in the editor.
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("= Title\n\n#undefined_var");

  // The status + list reflect a LOCATED error (the line:col prefix proves a span).
  await expect(page.getByTestId("status")).toContainText(/error/i, { timeout: 30_000 });
  await expect(page.getByTestId("diagnostics")).toContainText(/\d+:\d+/, { timeout: 30_000 });

  // The error is painted IN the editor: a squiggly underline and/or a gutter
  // marker (either proves the in-editor mechanism is live).
  await expect(
    page
      .locator(
        '[data-testid="editor"] .cm-diagnostic-error, [data-testid="editor"] .cm-diagnostic-gutter-error',
      )
      .first(),
  ).toBeVisible({ timeout: 30_000 });

  // Clicking a located diagnostic row jumps into the editor (focuses it) — the
  // list is no longer the only way to find an error's position.
  await page.getByTestId("diagnostic").first().click();
  await expect(page.locator('[data-testid="editor"] .cm-editor.cm-focused')).toBeVisible();
  // The caret is ON the reported character, so a fix can be typed at once.
  await page.keyboard.type("Z");
  await expect(editor).toContainText("#Zundefined_var");
});

test("an error in Write view explains itself and stays on its words while typing", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("= Title\n\n#undefined_var");
  const mark = page.locator('[data-testid="editor"] .cm-diagnostic-error');
  await expect(mark).toHaveText("undefined_var", { timeout: 30_000 });
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await mark.hover();
  await expect(page.locator(".cm-diagnostic-tooltip")).toContainText("error: unknown variable: undefined_var");
  await expect(page.locator(".cm-diagnostic-gutter-error")).toHaveAttribute("title", /unknown variable/);

  // Every painted state, before and after each compile, marks the same words.
  await page.evaluate(() => {
    const seen = new Set<string>();
    Object.assign(window, { marked: seen });
    const sample = () => {
      const marks = [...document.querySelectorAll('[data-testid="editor"] .cm-diagnostic-error')];
      if (marks.length > 0) seen.add(marks.map((m) => m.textContent).join("|"));
      requestAnimationFrame(sample);
    };
    sample();
  });
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("Intro\n\nmore\n\n", { delay: 30 });
  await expect(page.getByTestId("status")).toContainText(/error/);
  expect(await page.evaluate(() => [...(window as unknown as { marked: Set<string> }).marked])).toEqual(["undefined_var"]);
});
