import { expect, test } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";

test("authorship keeps source and preview in their panes and distinguishes anonymous editors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoEditor(page, { id: "authorship" });
  const source = page.getByTestId("editor").locator(".cm-content");
  const preview = page.getByRole("region", { name: "Preview", exact: true });
  const status = page.getByTestId("status");
  await expect(status).toContainText("page(s)", { timeout: 60_000 });
  await source.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("First edit.");
  await expect(source).toContainText("First edit.");
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );

  // A new session gets a new anonymous identity. Both edits must remain distinct.
  await page.reload();
  await expect(source).toContainText("First edit.");
  await source.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" Second edit.");
  await expect(source).toContainText("Second edit.");
  await expect(status).toContainText("page(s)", { timeout: 60_000 });
  const original = await source.elementHandle();
  const widths = () =>
    Promise.all([
      source.evaluate((el) => el.clientWidth),
      preview.evaluate((el) => el.clientWidth),
    ]);
  const before = await widths();

  await chooseWorkspaceAction(page, "show-authorship");
  const legend = page.getByRole("group", { name: "Authorship" });
  await expect(legend.locator("span")).toHaveText(["Editor 1", "Editor 2"]);
  for (const label of ["Editor 1", "Editor 2"]) {
    await expect(
      source.locator(`.cm-attribution[title="${label}"]`).first(),
    ).toBeVisible();
  }
  await expect(source).toBeInViewport();
  await expect(preview.locator("svg.typst-doc").first()).toBeInViewport();
  expect(await widths()).toEqual(before);
  expect(await legend.evaluate((el) => el.clientHeight)).toBeLessThan(80);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-testid="tab"][data-tab="preview"]').click();
  await expect(preview).toBeVisible();
  await expect(legend).toBeHidden();
  await page.locator('[data-testid="tab"][data-tab="editor"]').click();
  await expect(source).toBeInViewport();
  await legend.getByRole("button", { name: "Hide authorship" }).click();
  await expect(legend).toHaveCount(0);
  await expect(source).toBeFocused();
  expect(
    await source.evaluate((el, previous) => el === previous, original),
  ).toBe(true);
});
