import { test, expect } from "@playwright/test";
import { createNamedLibraryProject, skipDemoSeed } from "./app-helpers.js";

test("project list has recent-first sorting and keyboard-safe actions without losing CRUD", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await page.goto("/library");
  await expect(page.getByTestId("library-empty")).toBeVisible();
  const primary = page.getByTestId("library-new-project");
  const search = page.getByTestId("library-search");
  expect(
    await primary.evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe("rgba(0, 0, 0, 0)");
  for (const name of [
    "Annus Mirabilis",
    "Research notes",
    "Quarterly report",
  ]) {
    await createNamedLibraryProject(page, name);
    await expect(
      page.locator('[data-testid="project-card"]', { hasText: name }),
    ).toBeVisible();
  }
  await expect(page.getByTestId("project-card")).toHaveCount(3);
  const titles = page.locator(".library-card-name");
  await expect(titles.first()).toHaveText("Quarterly report");
  await page.getByLabel("Sort by").selectOption("name");
  await expect(titles.first()).toHaveText("Annus Mirabilis");
  await expect(page.locator(".library-card-meta").first()).toContainText(
    "Edited",
  );
  const card = page
    .getByTestId("project-card")
    .filter({ hasText: "Research notes" });
  await expect(card.getByTestId("delete-project")).toHaveCount(0);
  await card.getByTestId("project-menu").click();
  await card.getByTestId("rename-project").click();
  const rename = page.getByRole("textbox", { name: "Rename Research notes" });
  await rename.fill("Field notes");
  await rename.press("Enter");
  const renamed = page
    .getByTestId("project-card")
    .filter({ hasText: "Field notes" });
  await expect(renamed.locator(".library-card-name")).toHaveText("Field notes");
  await renamed.getByTestId("project-menu").click();
  await page.keyboard.press("Escape");
  await expect(renamed.getByTestId("project-menu")).toBeFocused();
  await expect(renamed.getByTestId("project-menu")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await renamed.getByTestId("project-menu").click();
  await renamed.getByTestId("delete-project").click();
  await expect(renamed.getByTestId("delete-confirm")).toBeVisible();
  await renamed.getByTestId("delete-project-cancel").click();
  await expect(renamed.getByTestId("project-menu")).toBeFocused();
  await expect(renamed).toBeVisible();
  await renamed.getByTestId("project-menu").click();
  await renamed.getByTestId("delete-project").click();
  await renamed.getByTestId("delete-project-confirm").click();
  await expect(page.getByTestId("project-card")).toHaveCount(2);
  await page.getByTestId("show-archived").check();
  await expect(renamed).toBeVisible();
  await renamed.getByTestId("project-menu").click();
  await renamed.getByTestId("archive-project").click();
  await expect(page.getByTestId("project-card")).toHaveCount(3);
  await search.fill("Quarterly");
  await expect(page.getByTestId("project-card")).toHaveCount(1);
  await page.getByTestId("open-project").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("open-library")).toBeVisible({
    timeout: 60_000,
  });
});

test("a cold open keeps the edit time and the cached proof belongs to the signed-in account", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await page.addInitScript(() => {
    (
      window as unknown as { __GALLEY_CONFIG__: { auth: boolean } }
    ).__GALLEY_CONFIG__ = { auth: true };
  });
  let account = "oidc:alice";
  await page.route("**/auth/me", (route) =>
    route.fulfill({
      json: { authenticated: true, userId: account, display: account },
    }),
  );
  await page.goto("/library");
  await page.getByTestId("library-new-project").click();
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await expect(editor).toBeFocused();
  await page.keyboard.type("Alice's draft");
  await expect(page.getByTestId("preview").locator("svg").first()).toBeVisible({
    timeout: 60_000,
  });
  const projectPath = new URL(page.url()).pathname;
  await page.getByTestId("open-library").click();
  const row = page.getByTestId("project-card");
  await expect(row.locator("img.library-thumbnail")).toBeVisible();
  const edited = await row.locator("time").getAttribute("datetime");
  expect(edited).toBeTruthy();

  await page.goto(projectPath);
  await expect(editor).toContainText("Alice's draft");
  await page.getByTestId("open-library").click();
  await expect(row.locator("time")).toHaveAttribute("datetime", edited!);

  account = "oidc:bob";
  await page.reload();
  await expect(row).toHaveCount(1);
  await expect(row.locator("img.library-thumbnail")).toHaveCount(0);
  account = "oidc:alice";
  await page.reload();
  await expect(row.locator("img.library-thumbnail")).toBeVisible();
});
