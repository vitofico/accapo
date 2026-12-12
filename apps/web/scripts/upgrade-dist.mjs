import { expect } from "@playwright/test";
import { staticSession } from "./static-session.mjs";

const [previous, candidate] = process.argv.slice(2);
if (!candidate)
  throw Error("Provide previous and candidate web dist directories");
await staticSession(
  previous,
  "/",
  async ({ page, select, editor, edit, compiled, saved }) => {
    const id = (name) => page.getByTestId(name);
    const history = async () => {
      await id("palette-button").click();
      await page.locator('[data-command-id="version-history"]').click();
    };
    await page.goto("/library");
    await id("library-new-project").click();
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const project = new URL(page.url()).pathname;
    const projectId = project.split("/").at(-1);
    expect(project).toMatch(/^\/p\//);
    await id("project-name").click();
    await id("project-name-input").fill("Upgrade fixture");
    await id("project-name-input").press("Enter");
    await expect(id("project-name")).toHaveText("Upgrade fixture");
    const owner = () =>
      page.evaluate(async (key) => {
        const db = await new Promise((ok, fail) => {
          const req = indexedDB.open("galley-registry-v1");
          req.onsuccess = () => ok(req.result);
          req.onerror = () => fail(req.error);
        });
        try {
          return await new Promise((ok, fail) => {
            const req = db
              .transaction("projects")
              .objectStore("projects")
              .get(key);
            req.onsuccess = () => ok(req.result?.ownerId);
            req.onerror = () => fail(req.error);
          });
        } finally {
          db.close();
        }
      }, projectId);
    const author = await owner();
    expect(author).toBeTruthy();
    if ((await id("contents-toggle").getAttribute("aria-expanded")) !== "true")
      await id("contents-toggle").click();
    await id("new-file-path").fill("/chapter.typ");
    await id("add-file").click();
    const file = (name) =>
      page.locator('[data-testid="project-file"][data-path="/' + name + '"]');
    await file("chapter.typ").click();
    await edit("Chapter from the previous release");
    await file("main.typ").click();
    await id("upload-binary-input").setInputFiles({
      name: "upgrade.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
    const illustration = page.locator('[data-testid="preview"] image').first();
    const body =
      '\n\n#include "chapter.typ"\n\n#image("upgrade.png", width: 1cm)';
    await edit("= First draft" + body);
    await expect(illustration).toBeVisible({ timeout: 60_000 });
    await history();
    await id("save-version-name").fill("Before upgrade");
    await id("save-version").click();
    await expect(
      id("history-version").filter({ hasText: "Before upgrade" }),
    ).toBeVisible();
    await id("history-overlay")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await edit("= Last draft" + body);
    await saved();
    await page.goto("about:blank");
    select(candidate);
    await page.goto("/library");
    const row = page.locator(
      '[data-testid="project-card"][data-project-id="' + projectId + '"]',
    );
    await expect(row).toContainText("Upgrade fixture", { timeout: 30_000 });
    expect(await owner()).toBe(author);
    await row.getByTestId("open-project").click();
    await expect(editor).toContainText("Last draft", { timeout: 30_000 });
    await compiled();
    await expect(illustration).toBeVisible({ timeout: 30_000 });
    await history();
    await page
      .getByRole("button", { name: "Restore Before upgrade", exact: true })
      .click();
    await expect(editor).toContainText("First draft", { timeout: 30_000 });
    await edit("= Candidate draft" + body);
    await page.reload();
    await expect(editor).toContainText("Candidate draft", { timeout: 30_000 });
    await compiled();
    await expect(illustration).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(project);
    if ((await id("contents-toggle").getAttribute("aria-expanded")) !== "true")
      await id("contents-toggle").click();
    await file("chapter.typ").click();
    await expect(editor).toContainText("Chapter from the previous release");
  },
);
