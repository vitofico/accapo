import { expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { staticSession } from "./static-session.mjs";
const dist =
  process.argv[2] || fileURLToPath(new URL("../dist", import.meta.url));
await staticSession(
  dist,
  "/accapo/",
  async ({ page, editor, edit, compiled }) => {
    await page.goto("/accapo/library");
    await page.getByTestId("library-new-project").click();
    await expect(editor).toBeVisible({ timeout: 30_000 });
    const project = new URL(page.url()).pathname;
    expect(project).toMatch(/^\/accapo\/p\//);
    await edit("= First draft");
    expect((await page.goto(project)).status()).toBe(404);
    await compiled();
    await edit("= Pages candidate\n\nPersistent glyphs.");
    expect((await page.reload()).status()).toBe(404);
    await expect(editor).toContainText("Persistent glyphs.");
    await compiled();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(page.getByTestId("settings-page")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByRole("link", { name: "Source and licenses" }),
    ).toHaveAttribute("href", "/accapo/notices.html");
    await page.getByTestId("settings-back").click();
    await expect(page).toHaveURL(new RegExp(project + "$"));
    await page.getByTestId("share-button").click();
    await page.getByTestId("start-share").click();
    await expect(
      page.getByText(/sharing needs a configured relay/i).first(),
    ).toBeVisible({ timeout: 15_000 });
    await page.goto("/accapo/notices.html");
    await expect(
      page.getByRole("heading", { name: "Source and licenses" }),
    ).toBeVisible();
  },
);
