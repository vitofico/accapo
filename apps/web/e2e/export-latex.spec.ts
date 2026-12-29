import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";

test("exports an editable manuscript from the live main file using a supplied template", async ({
  page,
}) => {
  await page.goto("/?seed=einstein");
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    '#set document(title: "Field & Flow", author: "A. Writer")\n= Findings\n\nYield was 80%.',
  );
  const menu = page.getByTestId("export-menu-button");
  await menu.click();
  await page.getByTestId("export-latex").click();
  const dialog = page.getByRole("dialog", { name: "Export LaTeX" });
  const select = dialog.getByRole("combobox");
  await expect(select).toBeFocused();
  await select.selectOption("custom");
  const prepare = dialog.getByRole("button", { name: "Prepare LaTeX" });
  const upload = (body: string) =>
    dialog.locator('input[type="file"]').setInputFiles({
      name: "journal.tex",
      mimeType: "text/plain",
      buffer: Buffer.from(
        [
          "\\documentclass{article}",
          "\\title{ {{title}} }",
          "\\author{ {{author}} }",
          "\\begin{document}",
          "\\maketitle",
          body,
          "\\end{document}",
        ].join("\n"),
      ),
    });
  await upload("Sample");
  await prepare.click();
  await expect(dialog.getByRole("alert")).toContainText("{{body}}");
  await upload("{{body}}");
  await prepare.click();
  await dialog.getByText("Preview main.tex").click();
  await expect(dialog.getByRole("textbox")).toHaveValue(/Yield was 80\\%/);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Download ZIP" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("manuscript.zip");
  const files = unzipSync(await readFile(await download.path()));
  expect(Object.keys(files)).toEqual(["main.tex"]);
  expect(strFromU8(files["main.tex"]!)).toContain("\\title{ Field \\& Flow }");
  expect(strFromU8(files["main.tex"]!)).toContain("\\section{Findings}");
  await expect(editor).toContainText("Yield was 80%.");
  await expect(menu).toBeFocused();
});
