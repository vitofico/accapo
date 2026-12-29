import { expect, test, type Page } from "@playwright/test";
import {
  createNamedLibraryProject,
  skipDemoSeed,
  suppressCoachOverlay,
} from "./app-helpers.js";

async function openProjects(page: Page, names: string[]) {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/library");
  await expect(page.getByTestId("library-empty")).toBeVisible();
  for (const name of names) await createNamedLibraryProject(page, name);
  const cards = page.getByTestId("project-card");
  await expect(cards).toHaveCount(names.length);
  return cards;
}

test("pin, file and reopen a project through navigation and the command palette", async ({
  page,
}) => {
  const cards = await openProjects(page, ["Optics", "Thermodynamics"]);
  const nav = page.getByRole("navigation", { name: "Project navigation" });
  // A section with a count is named "Pinned 1" or "Collection: Lessons, 1 project".
  const section = (name: string) =>
    nav.getByRole("button", { name: new RegExp(`^${name}(,? \\d.*)?$`) });
  const optics = cards.filter({ hasText: "Optics" });
  await optics.getByTestId("project-menu").click();
  await optics
    .getByRole("button", { name: "Pin project", exact: true })
    .click();
  await section("Pinned").click();
  await expect(cards).toHaveCount(1);
  await expect(
    optics.getByRole("button", { name: "Unpin Optics" }),
  ).toHaveAttribute("aria-pressed", "true");

  await section("New collection").click();
  const create = page.getByRole("dialog", { name: "New collection" });
  await create.getByLabel("Collection name").fill("Lessons");
  await create.getByRole("button", { name: "Create collection" }).click();
  await expect(section("Collection: Lessons")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(cards).toHaveCount(0);
  await section("All projects").click();
  await optics.getByTestId("project-menu").click();
  await optics.getByRole("button", { name: /^Add to collection/ }).click();
  const filing = page.getByRole("dialog", { name: "Organize in collections" });
  await filing.getByRole("button", { name: /Lessons/ }).click();
  await nav
    .getByRole("button", { name: "Collection: Lessons, 1 project", exact: true })
    .click();
  await expect(cards).toHaveCount(1);
  await expect(optics).toBeVisible();

  const palette = page.getByTestId("command-palette-input");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette).toBeFocused();
  await palette.fill("Gallery view");
  await palette.press("Enter");
  await expect(
    page.getByRole("button", { name: "Gallery view" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(section("Collection: Lessons")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(optics).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Gallery view" }),
  ).toHaveAttribute("aria-pressed", "true");

  // A project outside this collection remains reachable by keyboard.
  await page.keyboard.press("ControlOrMeta+k");
  await palette.fill("Thermodynamics");
  await palette.press("Enter");
  await expect(page.getByTestId("project-name")).toHaveText("Thermodynamics");
  await page.getByTestId("open-library").click();
  await expect(section("Collection: Lessons")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(cards).toHaveCount(1);
  await section("Recent").click();
  await expect(cards.first()).toContainText("Thermodynamics");
});

test("Shift-click selects the visible range and undo restores just the trashed rows", async ({
  page,
}) => {
  const cards = await openProjects(page, ["April", "June", "March", "May"]);
  await page.getByLabel("Sort by").selectOption("name");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const open = (name: string) =>
    cards.filter({ hasText: name }).getByTestId("open-project");
  await open("April").click();
  await open("March").click({ modifiers: ["Shift"] });
  const bulk = page.getByRole("group", { name: "Organize selected projects" });
  await expect(bulk.getByRole("status")).toContainText("3 selected");
  await expect(page.getByLabel("Select June", { exact: true })).toBeChecked();
  await expect(
    page.getByLabel("Select May", { exact: true }),
  ).not.toBeChecked();
  await bulk.getByRole("button", { name: "Move selected to trash" }).click();
  await bulk.getByRole("button", { name: "Confirm move to trash" }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("May");
  await page.getByRole("button", { name: "Undo move to trash" }).click();
  await expect(cards).toHaveCount(4);
  await expect(bulk).toBeHidden();
  await expect(
    page.getByTestId("select-project").and(page.locator(":checked")),
  ).toHaveCount(0);
});

test("search and filter choices stay in one tab and the phone drawer changes sections", async ({
  page,
}) => {
  const cards = await openProjects(page, ["Spring notes", "Winter notes"]);
  const search = page.getByTestId("library-search");
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill("Spring");
  const filters = page.getByText("Filters", { exact: true });
  await filters.click();
  const ownership = page.getByRole("combobox", { name: "Ownership" });
  await ownership.selectOption("shared");
  await expect(page.getByTestId("library-no-matches")).toBeVisible();
  await page.reload();
  await expect(search).toHaveValue("Spring");
  await expect(page.getByTestId("library-no-matches")).toBeVisible();
  await filters.click();
  await expect(ownership).toHaveValue("shared");
  await ownership.selectOption("mine");
  await expect(cards).toHaveCount(1);
  await page.keyboard.press("Escape");

  const other = await page.context().newPage();
  try {
    await other.goto("/library");
    await expect(other.getByTestId("library-search")).toHaveValue("");
    await expect(other.getByTestId("project-card")).toHaveCount(2);
  } finally {
    await other.close();
  }
  await expect(search).toHaveValue("Spring");
  await page.setViewportSize({ width: 390, height: 780 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  const nav = page.getByRole("navigation", { name: "Project navigation" });
  await nav.getByRole("button", { name: /^Trash/ }).click();
  await expect(nav).toBeHidden();
  await expect(
    page.getByRole("heading", { level: 1, name: /Trash/ }),
  ).toBeVisible();
  await expect(search).toHaveValue("");
  await expect(cards).toHaveCount(0);
  expect(
    await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1),
  ).toBe(true);
});

test("remote titles follow the same search and name ordering without restoring", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await page.addInitScript(() =>
    Object.defineProperty(window, "__GALLEY_CONFIG__", {
      value: { auth: true, serverCopy: true },
    }),
  );
  await page.route("**/auth/me", (r) =>
    r.fulfill({
      json: {
        authenticated: true,
        userId: "oidc:library-test",
        display: "Test",
      },
    }),
  );
  let restoreAttempts = 0;
  await page.route("**/auth/project-replicas**", (r) => {
    if (
      r.request().method() !== "GET" ||
      !new URL(r.request().url()).pathname.endsWith("/project-replicas")
    ) {
      restoreAttempts++;
      return r.abort();
    }
    return r.fulfill({
      json: {
        replicas: ["Stars", "Astronomy"].map((name, i) => ({
          name,
          kind: "copy",
          projectId: "there-" + i,
          roomId: "share-abcdefghijklmnop" + i,
        })),
        localOnly: [],
      },
    });
  });
  await page.goto("/library");
  const remote = page.getByTestId("connected-project-card");
  await expect(remote).toHaveCount(2);
  // A direct visit has no editor styles loaded yet. Opening Account must
  // overlay the list without pushing the projects down the page.
  const heading = page.getByRole("heading", { level: 1 });
  const top = await heading.evaluate((el) => el.getBoundingClientRect().top);
  await page.getByTestId("account-chip").click();
  await expect(page.getByTestId("account-popover")).toBeVisible();
  expect(await heading.evaluate((el) => el.getBoundingClientRect().top)).toBe(
    top,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("library-empty")).toHaveCount(0);
  await page.getByLabel("Sort by").selectOption("name");
  await expect(remote.first()).toContainText("Astronomy");
  const search = page.getByTestId("library-search");
  await search.fill("astro");
  await expect(remote).toHaveCount(1);
  await search.fill("absent");
  await expect(page.getByTestId("library-no-matches")).toBeVisible();
  await expect(remote).toHaveCount(0);
  expect(restoreAttempts).toBe(0);
});

test("Continue working returns to the opted-in writing position", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/library");
  await page.getByTestId("library-new-project").click();
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.insertText("A short line.");
  await page.getByTestId("status-chip").click();
  await page.getByText("Reading trail and reminders", { exact: true }).click();
  await page.getByLabel("Remember my cursor when leaving").check();
  await page.keyboard.press("Escape");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.getByTestId("open-library").click();
  await page
    .locator(".desk-continue")
    .getByRole("button", { name: /Resume writing/ })
    .click();
  await expect(editor).toContainText("A short line.");
  await expect
    .poll(() =>
      editor.evaluate((e) => {
        const selection = window.getSelection();
        return selection?.anchorNode && e.contains(selection.anchorNode)
          ? selection.anchorOffset
          : -1;
      }),
    )
    .toBe(12);
  await page.keyboard.insertText(" here");
  await expect(editor).toContainText("A short line here.");
});

test("naming a new project keeps focus while its editor loads", async ({ page }) => {
  await page.addInitScript(() => {
    // Open the name field as soon as the name becomes editable.
    const observer = new MutationObserver(() => {
      const name = document.querySelector<HTMLElement>('[data-testid="project-name"][role="button"]');
      if (!name) return;
      observer.disconnect();
      name.click();
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/library");
  await page.getByTestId("library-new-project").click();
  await expect(page.locator('[data-testid="editor"] .cm-content')).toBeVisible();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const input = page.getByTestId("project-name-input");
  await expect(input).toBeFocused();
  await input.fill("Field notes");
  await input.press("Enter");
  await expect(page.getByTestId("project-name")).toHaveText("Field notes");
});

test("a closed dialog gives focus back to the button that opened it", async ({
  page,
}) => {
  const cards = await openProjects(page, ["Optics"]);
  const storage = page.getByRole("button", { name: "Storage & recovery" });
  await storage.focus();
  await page.keyboard.press("Enter");
  const dialog = page.locator("dialog.desk-dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(storage).toBeFocused();
  await expect(cards).toHaveCount(1);
});

test("trashed projects stay readable and are counted for screen readers", async ({
  page,
}) => {
  const cards = await openProjects(page, ["April", "June"]);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const name of ["April", "June"])
    await page.getByLabel(`Select ${name}`, { exact: true }).check();
  const bulk = page.getByRole("group", { name: "Organize selected projects" });
  await bulk.getByRole("button", { name: "Move selected to trash" }).click();
  await bulk.getByRole("button", { name: "Confirm move to trash" }).click();
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: /^Trash\s*2$/ }).click();
  await expect(cards).toHaveCount(2);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const ratio = await cards
      .first()
      .locator(".library-card-meta")
      .evaluate((node) => {
        const canvas = document.createElement("canvas").getContext("2d", {
          willReadFrequently: true,
        })!;
        const luminance = (color: string) => {
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) =>
            v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
          );
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        let ground: Element | null = node;
        for (let el: Element | null = node; el; el = el.parentElement)
          if (getComputedStyle(el).opacity !== "1") return 0;
        while (
          ground &&
          getComputedStyle(ground).backgroundColor === "rgba(0, 0, 0, 0)"
        )
          ground = ground.parentElement;
        const [low, high] = [
          luminance(getComputedStyle(node).color),
          luminance(getComputedStyle(ground!).backgroundColor),
        ].sort((a, b) => a - b);
        return (high! + 0.05) / (low! + 0.05);
      });
    expect(ratio, colorScheme).toBeGreaterThanOrEqual(4.5);
  }
});

test("library fields are large enough that a phone does not zoom in", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 780 });
  const cards = await openProjects(page, ["Optics"]);
  await cards.getByTestId("project-menu").click();
  await cards.getByText("Edit tags").click();
  await expect(cards.getByTestId("add-tag-input")).toBeVisible();
  const small = () =>
    page
      .locator('.library :is(input:not([type="checkbox"]), select)')
      .evaluateAll((fields) =>
        fields
          .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
          .map((field) => field.outerHTML),
      );
  expect(await small()).toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByLabel("Select Optics", { exact: true }).check();
  await expect(page.getByLabel("Tag selected projects")).toBeVisible();
  expect(await small()).toEqual([]);
});
