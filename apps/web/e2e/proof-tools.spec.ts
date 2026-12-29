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

  const proof = page.getByRole("region", { name: "Document proof" });
  // Another zoom keeps the passage that was at the top of the pane.
  const topPosition = () =>
    proof.evaluate((node) => {
      const page = node.querySelector("svg")!.getBoundingClientRect();
      return (node.getBoundingClientRect().top - page.top) / page.height;
    });
  await proof.evaluate((node) => (node.scrollTop = node.scrollHeight / 2));
  await expect.poll(topPosition).toBeGreaterThan(0.4);
  const before = await topPosition();
  await button("Custom zoom").click();
  await zoom.fill("200");
  await zoom.press("Enter");
  await expect(page.getByTestId("preview-zoom-level")).toHaveText("200%");
  expect(Math.abs((await topPosition()) - before)).toBeLessThan(0.01);
  // Without a pointer: the proof takes focus and scrolls with the usual keys.
  await proof.focus();
  await page.keyboard.press("End");
  const top = () => proof.evaluate((node) => node.scrollTop);
  await expect.poll(top).toBeGreaterThan(0);
  await page.keyboard.press("Home");
  await expect.poll(top).toBe(0);

  await button("Custom zoom").click();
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
  await expect(page.getByText(/^1 page · .+\.png$/)).toBeVisible();
});
