import { chooseWorkspaceAction } from "./workspace-actions.js";
import { test, expect } from "@playwright/test";
import { gotoEditor, suppressCoachOverlay } from "./app-helpers.js";

/**
 * Wave-4 coordinator sweep — proving the newly-activated multimodal (#8/#10) and
 * citation (#17.1/#17.4) affordances are REACHABLE on the default `/` route
 * (which boots ProjectApp with the Demo model).
 *
 *   - Figure panel: the capability-gated vision section is wired and mounts.
 *     The Demo model's probe is local/instant and reports supportsImageInput:false,
 *     so the calm "connect a vision-capable model" hint (figure-vision-disabled)
 *     is shown — proving the probe-on-open + capability gate are wired end to end.
 *   - Citation panel: the new library-import and literature-search mode tabs are
 *     present and reachable; the library tab reveals its paste input.
 *
 * Robust waits throughout; no exact model output is asserted.
 */

async function waitReady(page: import("@playwright/test").Page) {
  // Default route boots ProjectApp: the file rail + compile status both settle.
  await expect(page.getByTestId("open-library")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
}

test("#8/#10 figure: the capability-gated vision section is reachable (Demo → disabled hint)", async ({
  page,
}) => {
  await gotoEditor(page);
  await waitReady(page);

  // Open the Figure panel via its existing control; this triggers the probe-on-open.

  await chooseWorkspaceAction(page, "insert-tools");
  await page.getByTestId("figure-button").click();
  await expect(page.getByTestId("figure-panel")).toBeVisible();

  // Demo model probes locally → supportsImageInput:false → the calm vision hint.
  // This proves the capabilities prop is wired (the section only mounts when
  // capabilities !== undefined) AND that it self-gates honestly.
  await expect(page.getByTestId("figure-vision-disabled")).toBeHidden();
  await page.getByText("Sketch import and visual review", { exact: false }).click();
  await expect(page.getByTestId("figure-vision-disabled")).toBeVisible({ timeout: 30_000 });
});

test("#17.1/#17.4 citation: library-import and literature-search modes are reachable", async ({
  page,
}) => {
  await gotoEditor(page);
  await waitReady(page);


  await chooseWorkspaceAction(page, "insert-tools");
  await page.getByTestId("add-citation").click();
  await expect(page.getByTestId("citation-panel")).toBeVisible();

  // The new mode tabs are present alongside the original paste mode.
  await page.getByTestId("manage-sources").click();
  await expect(page.getByTestId("citation-mode-library")).toBeVisible();
  await expect(page.getByTestId("citation-mode-search")).toBeVisible();

  // Clicking the library tab reveals its BibTeX/RIS paste input.
  await page.getByTestId("citation-mode-library").click();
  await expect(page.getByTestId("citation-library-input")).toBeVisible();
});

test("a sketch can be retried, a refused insert says so and page ranges are checked", async ({ page, browser }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "openai-compatible",
        label: "Fixture",
        baseUrl: location.origin + "/sketch/v1",
        model: "vision",
        imageModel: "art",
        isLocal: false,
        transport: { mode: "direct", apiKey: "fixture" },
      }),
    ),
  );
  let sketches = 0;
  await page.route("**/sketch/v1/chat/completions", (route) => {
    const body = route.request().postData()!;
    const isSketch = body.includes("CeTZ");
    if (isSketch) sketches += 1;
    return route.fulfill({
      json: {
        id: "test",
        model: "vision",
        created: 1,
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: isSketch ? "#rect[Box]" : "white" },
            finish_reason: "stop",
          },
        ],
      },
    });
  });
  // Importing a sketch needs the package-aware compile fixture.
  await gotoEditor(page, { query: "serverCompile=1&compileUrl=http://localhost:3002/compile" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await page.getByTestId("share-button").click();
  await page.getByTestId("start-share").click();
  await expect(page.getByTestId("share-link")).toBeVisible({ timeout: 30_000 });
  const shareUrl = await page.getByTestId("share-link").inputValue();
  await page.keyboard.press("Escape");

  // The figure tools ask for no vision check of their own; this one is remembered.
  await page.locator('[data-testid="editor"] .cm-content').focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.locator(".cm-comment-bubble").getByText("Illustrate").click();
  const illustrate = page.getByTestId("generated-image-panel");
  await illustrate.getByRole("button", { name: "Check vision for captions" }).click();
  await expect(illustrate.getByRole("checkbox", { name: "Draft caption and alt text" })).toBeVisible();
  // Nothing was written, so closing asks nothing.
  await illustrate.getByRole("button", { name: "Close image generator" }).click();
  await expect(illustrate).toHaveCount(0);

  await chooseWorkspaceAction(page, "insert-tools");
  await page.getByTestId("figure-button").click();
  await page.getByText("Sketch import and visual review", { exact: false }).click();
  const image = {
    name: "sketch.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  };
  const input = page.getByTestId("figure-vision-sketch-input");
  for (const round of [1, 2]) {
    await input.setInputFiles(image);
    await expect.poll(() => sketches).toBe(round);
    await expect(page.getByTestId("figure-vision-sketch-snippet")).toBeVisible({ timeout: 60_000 });
    // An empty value is what lets the same file count as a new choice.
    await expect(input).toHaveValue("");
  }

  // A collaborator rewrites the passage it should replace: no place is left for it.
  const visitor = await browser.newContext();
  const other = await visitor.newPage();
  await suppressCoachOverlay(other);
  await other.goto(shareUrl);
  await other.getByRole("button", { name: "Continue without a name" }).click();
  const text = other.locator('[data-testid="editor"] .cm-content');
  await expect(text).toContainText("Untitled", { timeout: 30_000 });
  await text.click();
  await other.keyboard.press("ControlOrMeta+a");
  await other.keyboard.insertText("Another text.");
  await expect(page.getByText("Choose a new insertion point")).toBeVisible();
  await page.getByTestId("figure-vision-sketch-insert").click();
  await expect(page.getByTestId("insert-failed")).toBeVisible();
  await visitor.close();
  await expect(page.getByTestId("figure-vision-sketch-snippet")).toBeVisible();

  const altRun = page.getByTestId("figure-vision-alt-run");
  await page.getByLabel("Page with the figure").fill("99");
  await expect(page.getByTestId("figure-vision-alt-page-invalid")).toBeVisible();
  await expect(altRun).toBeDisabled();
  await page.getByLabel("Page with the figure").fill("1");
  await altRun.click();
  await expect(page.getByTestId("figure-vision-alt-text")).toHaveText("white");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    }),
  );
  const copy = page.getByTestId("figure-vision-alt-copy");
  await copy.click();
  await expect(page.getByText("Copy failed. Select the text to copy it.")).toBeVisible();
  await expect(copy).toHaveText("Copy");
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.resolve();
  });
  await copy.click();
  await expect(copy).toHaveText("Copied");

  const pages = page.getByLabel("Pages to review");
  const run = page.getByTestId("figure-vision-judge-run");
  await pages.fill("1-99");
  await expect(page.getByTestId("figure-vision-pages-invalid")).toBeVisible();
  await expect(run).toBeDisabled();
  await pages.fill("1");
  await expect(page.getByTestId("figure-vision-pages-invalid")).toHaveCount(0);
  await expect(run).toBeEnabled();
});
