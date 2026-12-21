import { expect, test, type Page } from "@playwright/test";
import {
  gotoEditor,
  skipDemoSeed,
  suppressCoachOverlay,
  createNamedLibraryProject,
} from "./app-helpers.js";

const content = (page: Page) =>
  page.locator('[data-testid="editor"] .cm-content').first();
async function replace(page: Page, text: string) {
  await content(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
  await expect(content(page)).toHaveText(text);
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    /^(saved|offline)$/,
  );
}

test("two local tabs seed once, exchange commits and reopen the same text", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  const id = "shared-local";
  await Promise.all([gotoEditor(page, { id }), gotoEditor(other, { id })]);
  await expect(content(other)).toBeVisible();
  await replace(page, "= First tab");
  await expect(content(other)).toHaveText("= First tab");
  await replace(other, "= Second");
  await expect(content(page)).toHaveText("= Second");
  await page.reload();
  await expect(content(page)).toHaveText("= Second");
});

test("restricted preferences do not block access to IndexedDB projects", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/");
  await createNamedLibraryProject(page, "Accessible");
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Access denied", "SecurityError");
      },
    }),
  );
  await page.reload();
  await expect(page.getByText(/Browser storage is restricted/)).toBeVisible();
  await page.getByRole("button", { name: "Storage & recovery" }).click();
  await page
    .getByText("Recover projects from this browser", { exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Back up Accessible" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Recover Accessible" }).click();
  await expect(
    page.getByTestId("project-card").filter({ hasText: "Accessible" }),
  ).toBeVisible();
});

test("prepared workspace opens cold offline with local editing, proof and reload", async ({
  page,
  context,
}) => {
  test.setTimeout(150_000);
  await skipDemoSeed(page);
  await page.goto("/");
  await page.getByText("Offline access", { exact: true }).click();
  await page.getByRole("button", { name: "Prepare offline access" }).click();
  await expect(page.getByTestId("offline-state")).toHaveText("Ready offline", {
    timeout: 80_000,
  });
  await gotoEditor(page, { id: "cold" });
  await replace(page, "= Before offline");
  const cold = await context.newPage();
  await suppressCoachOverlay(cold);
  await page.close();
  await context.setOffline(true);
  try {
    await cold.goto("/");
    await expect(cold.getByTestId("library-new-project")).toBeVisible();
    await cold.goto("/p/cold");
    await expect(content(cold)).toHaveText("= Before offline");
    await replace(cold, "= Edited offline");
    await expect(
      cold.locator('[data-testid="preview"] svg').first(),
    ).toBeVisible({ timeout: 30_000 });
    await cold.reload();
    await expect(content(cold)).toHaveText("= Edited offline");
  } finally {
    await context.setOffline(false);
  }
});
