import { test, expect } from "@playwright/test";
import { createNamedLibraryProject, skipDemoSeed } from "./app-helpers.js";

test("saved criteria can be reapplied and changed selections need a new trash confirmation", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await page.goto("/library");
  await expect(page.getByTestId("library-empty")).toBeVisible();
  for (const name of ["April", "May"])
    await createNamedLibraryProject(page, name);
  const search = page.getByTestId("library-search");
  await search.fill("apr");
  await page.locator(".library-views summary").click();
  await page.getByLabel("New view name").fill("Spring");
  await page.getByLabel("New view name").press("Enter");
  await page.getByLabel("Saved view", { exact: true }).selectOption("Spring");
  await search.press("Escape");
  await expect(page.getByTestId("project-card")).toHaveCount(2);
  await page.getByRole("button", { name: "Reapply saved view" }).click();
  await expect(search).toHaveValue("apr");
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all 2 shown" }).click();
  await page.getByRole("button", { name: "Move selected to trash" }).click();
  const confirm = page.getByRole("group", { name: "Confirm selected trash" });
  await expect(confirm).toBeVisible();
  await page.getByLabel("Select April", { exact: true }).uncheck();
  await expect(confirm).toHaveCount(0);
  await page.getByRole("button", { name: "Invert selection" }).click();
  await expect(page.getByLabel("Select April", { exact: true })).toBeChecked();
  await expect(
    page.getByLabel("Select May", { exact: true }),
  ).not.toBeChecked();

  await page.getByRole("button", { name: "Move selected to trash" }).click();
  await confirm.getByRole("button", { name: "Confirm move to trash" }).click();
  await expect(page.getByTestId("library-notice")).toContainText("1 of 1");
  await page.getByTestId("show-archived").check();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Select all 2 shown" }).click();
  await page.getByRole("button", { name: "Move selected to trash" }).click();
  await expect(confirm).toContainText("May");
  await expect(confirm).not.toContainText("April");
});

test("narrow template search can recover, focus a result and reset personalization", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto("/library");
  await page.getByTestId("library-new-from-template").click();
  const picker = page.getByTestId("template-picker");
  const search = picker.getByLabel("Find a template");
  await search.fill("no-match-000");
  await picker.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toBeFocused();
  await search.fill("Technical report");
  await search.press("ArrowDown");
  await expect(picker.locator('[data-template-id="report"]')).toBeFocused();
  const title = picker.getByLabel("Document title", { exact: true });
  await title.fill("Working title");
  await picker.getByRole("button", { name: "Reset customization" }).click();
  await expect(title).toHaveValue("");
  expect(
    await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
});
