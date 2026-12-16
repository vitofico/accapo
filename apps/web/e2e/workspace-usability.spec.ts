import { test, expect, type Page } from "@playwright/test";
import { gotoEditor, skipDemoSeed } from "./app-helpers.js";

async function openPicker(page: Page) {
  await page.goto("/library");
  await page.getByTestId("library-new-from-template").click();
  await expect(page.getByTestId("template-picker")).toBeVisible();
}

test.describe("small surfaces", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test("the sample appears before bulk operations and repeated Enter cancels deletion", async ({
    page,
  }) => {
    await page.goto("/library");
    const card = page.getByTestId("project-card").first();
    await expect(card.getByTestId("open-project")).toHaveAccessibleName(
      /^Open example /,
    );
    await expect(card.locator(".library-card-name")).toBeVisible();
    expect(
      (await card.locator(".library-card-name").boundingBox())!.y,
    ).toBeLessThan(500);
    await expect(page.locator(".library-bulk")).toHaveCount(0);
    await card.getByTestId("select-project").check();
    await expect(page.locator(".library-bulk")).toBeVisible();
    await card.getByTestId("select-project").uncheck();
    await expect(page.locator(".library-bulk")).toHaveCount(0);
    await card.getByTestId("project-menu").click();
    await card.getByTestId("delete-project").click();
    await card.getByTestId("delete-project-confirm").click();
    await expect(page.getByTestId("project-card")).toHaveCount(0);
    await page.getByTestId("show-archived").check();
    await card.getByTestId("project-menu").click();
    await card.getByTestId("delete-project").press("Enter");
    await expect(card.getByTestId("delete-project-cancel")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card.getByTestId("delete-confirm")).toHaveCount(0);
    await expect(card).toHaveAttribute("data-archived", "true");
  });

  test("template comparisons keep edits and zero visible matches cannot submit", async ({
    page,
  }) => {
    await openPicker(page);
    const picker = page.getByTestId("template-picker");
    const report = picker.locator('[data-template-id="report"]');
    await report.click();
    await picker
      .getByRole("button", { name: /Preview and customize.*Technical report/ })
      .click();
    const title = picker.getByLabel("Document title", { exact: true });
    const author = picker.getByLabel("Author", { exact: true });
    await title.fill("Café");
    await author.fill("Ada");
    await picker.getByRole("button", { name: "Back to templates" }).click();
    await expect(report).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(report).toHaveAttribute("aria-checked", "false");
    const search = picker.getByLabel("Find a template");
    await search.fill("NO-MATCH-1234567");
    await expect(picker.getByRole("radio")).toHaveCount(0);
    await expect(picker.getByTestId("template-proof")).toHaveCount(0);
    await expect(picker.getByTestId("template-pick")).toBeDisabled();
    await search.press("Enter");
    await expect(picker).toBeVisible();
    await search.fill("Technical report");
    await expect(report).toHaveAttribute("aria-checked", "true");
    await expect(title).toHaveValue("Café");
    await expect(author).toHaveValue("Ada");
    await picker.getByTestId("template-cancel").click();
    await page.getByTestId("library-new-from-template").click();
    await report.click();
    await expect(title).toHaveValue("");
    await expect(author).toHaveValue("");
  });

  test("two taps launch local practice, whose modal owns the keyboard and clears stale proposals", async ({
    page,
  }) => {
    await gotoEditor(page);
    await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
      timeout: 60_000,
    });
    await page.getByTestId("palette-button").tap();
    await page
      .getByRole("button", { name: /Practice · Write and review offline/ })
      .tap();
    const dialog = page.getByRole("dialog", {
      name: "Try your first writing loop",
    });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
    await dialog.getByRole("button", { name: "3. agent" }).click();
    await dialog.getByRole("button", { name: /Simulate/ }).click();
    await dialog.getByRole("button", { name: "1. write" }).click();
    await dialog.getByRole("textbox").fill("日本語の文章");
    await expect(
      dialog.getByRole("button", { name: "4. review" }),
    ).toBeDisabled();
    await dialog.getByRole("button", { name: "3. agent" }).click();
    await dialog.getByRole("button", { name: /Simulate adding/ }).click();
    await expect(dialog.getByTestId("diff-review")).toContainText(
      "A clearer next step.",
    );
    await page.keyboard.press("Escape");
    await page.getByTestId("palette-button").tap();
    await expect(page.locator(".practice-invite")).toHaveCount(0);
    await page
      .getByTestId("command-palette-input")
      .fill("Practice the writing loop");
    await expect(
      page.getByTestId("command-palette-item").first(),
    ).toBeEnabled();
  });

  test("at 320 px count controls reflow and the method is available from the proof", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 780 });
    await gotoEditor(page);
    await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
      timeout: 60_000,
    });
    const stats = page.getByTestId("doc-stats");
    await expect(stats).toBeVisible();
    for (const value of ["source", "selection", "rendered"]) {
      await stats.getByLabel("Word count scope").selectOption(value);
      expect(
        await stats.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
    }
    await stats.locator("summary").click();
    await stats.getByLabel("Language-aware estimate").check();
    await expect(stats.locator("summary")).toHaveText("Language estimate");
  });
});

test("authoring lesson compiles locally, cancels cleanly and inserts one undoable change", async ({
  page,
}) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.fill("Original");
  const open = async () => {
    await page.getByTestId("palette-button").click();
    // The palette clears the previous query and restores focus on open.
    const input = page.getByTestId("command-palette-input");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await input.fill("Learn Typst offline");
    await expect(page.getByRole("option", { selected: true, name: /Learn Typst offline/ })).toBeVisible();
    await page.keyboard.press("Enter");
  };
  const dialog = page.getByRole("dialog", { name: "Learn Typst offline" });
  await open();
  await dialog.getByLabel("Heading text").fill("First attempt");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(editor).toHaveText("Original");
  await open();
  await dialog.getByLabel("Heading text").fill("Real heading");
  const insert = dialog.getByRole("button", {
    name: "Insert after cursor line",
  });
  await expect(insert).toBeEnabled({ timeout: 60_000 });
  await insert.click();
  await expect(editor).toContainText("= Real heading");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toHaveText("Original");
});

test("clearing a saved filter still works when its last tag is removed", async ({page}) => {
  await page.goto("/library");
  const card = page.getByTestId("project-card").first();
  await card.getByTestId("project-menu").click();
  await card.getByTestId("edit-tags").click();
  await card.getByTestId("add-tag-input").fill("draft");
  await card.getByTestId("add-tag-input").press("Enter");
  await page.getByTestId("tag-filter-chip").filter({hasText:"draft"}).click();
  await page.locator(".library-views summary").click();
  await page.getByLabel("New view name").fill("Drafts");
  await page.getByRole("button", {name:"Save view", exact:true}).click();
  await card.getByTestId("project-menu").click();
  await card.getByTestId("edit-tags").click();
  await card.getByTestId("remove-tag").click();
  await expect(page.getByTestId("project-card")).toHaveCount(0);
  const clear = page.getByRole("button", {name:"Clear filters"});
  await clear.click();
  await expect(card).toBeVisible();
  const views = page.getByLabel("Saved view", {exact:true});
  await views.selectOption("Drafts");
  await expect(page.getByTestId("project-card")).toHaveCount(0);
  await clear.click();
  await expect(card).toBeVisible();
  await expect(views).toHaveValue("");
  await expect(views.locator("option", {hasText:"Drafts"})).toHaveCount(1);
});

test("registration failure leaves the picker available and retry creates one project", async ({page}) => {
  await skipDemoSeed(page);
  await openPicker(page);
  await page.evaluate(() => {
    const transact = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const [stores, mode] = args;
      if (mode === "readwrite" && Array.isArray(stores) && stores.includes("projects") && stores.includes("members")) {
        IDBDatabase.prototype.transaction = transact;
        throw new DOMException("Registration unavailable", "QuotaExceededError");
      }
      return transact.apply(this, args);
    };
  });
  const picker = page.getByTestId("template-picker");
  await picker.locator('[data-template-id="report"]').click();
  const title = picker.getByLabel("Document title", {exact:true});
  await title.fill("Retry this report");
  await picker.getByTestId("template-pick").click();
  await expect(picker.getByRole("alert")).toContainText("Could not create this project");
  await expect(title).toHaveValue("Retry this report");
  await expect(picker.locator('[data-template-id="report"]')).toHaveAttribute("aria-checked","true");
  await picker.getByTestId("template-pick").click();
  await expect(page).toHaveURL(/\/p\//);
  await page.getByTestId("open-library").click();
  await expect(page.getByTestId("project-card")).toHaveCount(1);
});

test.describe("Italian entry flow", () => {
  test.use({ locale: "it-IT" });
  test("projects to template to PDF uses the selected interface language", async ({
    page,
  }) => {
    await openPicker(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "it");
    await expect(page.getByRole("heading", { name: "Progetti" })).toBeVisible();
    await page.locator('[data-template-id="report"]').click();
    await page.getByLabel("Titolo del documento").fill("Relazione 2026");
    await page.getByRole("button", { name: "Usa modello" }).click();
    await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
      timeout: 60_000,
    });
    await expect(page.getByTestId("export-menu-button")).toContainText(
      "Esporta",
    );
    await page.getByTestId("export-menu-button").click();
    await expect(page.getByTestId("export-pdf")).toContainText("Esporta PDF");
  });
});
