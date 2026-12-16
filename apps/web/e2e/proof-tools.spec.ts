import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

test("proof navigation, exact zoom, rendered matches and PNG range recovery", async ({
  page,
}) => {
  await gotoEditor(page);
  await page
    .locator('[data-testid="editor"] .cm-content')
    .fill("Alpha\n#pagebreak()\nalpha\n#pagebreak()\nFinal");
  await expect(page.getByTestId("status")).toHaveText(/3 page\(s\)/, {
    timeout: 60000,
  });
  await page.getByTestId("view-preview").click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Custom zoom").focus();
  await button("Custom zoom").click();
  const zoom = page.getByRole("spinbutton", { name: /Zoom/ });
  await zoom.fill("142");
  await zoom.press("Enter");
  await expect(page.getByTestId("preview-zoom-level")).toHaveText("142%");
  await button("Thumbnails").click();
  await page.keyboard.press("End");
  await expect(button("Go to page 3")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button("Thumbnails")).toBeFocused();
  await button("Text reader").click();
  const find = page.getByRole("searchbox", { name: "Find in proof" });
  await find.fill("alpha");
  await expect(page.locator(".rendered-text-reader mark")).toHaveText("Alpha");
  await find.press("Enter");
  await expect(page.locator(".rendered-text-reader mark")).toHaveText("alpha");
  await find.press("Escape");
  await expect(find).toHaveValue("");
  await page.getByTestId("export-menu-button").click();
  await page.getByTestId("export-png-range").click();
  await page.getByLabel("First page", { exact: true }).fill("2");
  await page.getByLabel("Last page", { exact: true }).fill("1");
  await expect(button("Export pages")).toBeDisabled();
  await button("Only page 2").click();
  await expect(button("Export pages")).toBeEnabled();
  await expect(page.getByText("1 page · document.png")).toBeVisible();
});
