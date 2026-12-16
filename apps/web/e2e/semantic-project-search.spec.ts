import { expect, test, type Page } from "@playwright/test";
import { suppressCoachOverlay, skipDemoSeed } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

async function setEditorText(page: Page, text: string) {
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
  await expect(editor).toContainText(text);
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
}

test("searches saved passages only after opt-in and submit, and opens the matching file", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  // Signed-in bookmarks can only open a registered project or restore a replica.
  async function createProject() {
    await page.goto("/library");
    await page.getByTestId("library-new-project").click();
    await expect(page).toHaveURL(/\/p\/[^/]+$/);
    return new URL(page.url()).pathname.split("/").pop()!;
  }
  await page.addInitScript(() => {
    Object.defineProperty(window, "__GALLEY_CONFIG__", {
      value: {
        auth: true,
        serverCopy: true,
        managedProvider: { label: "Svincolo" },
      },
    });
  });
  const testAccount = "oidc:semantic-search-test";
  let account = testAccount;
  await page.route("**/auth/me", (route) =>
    route.fulfill({ json: { authenticated: true, userId: account } }),
  );
  async function expectAccountEdit(projectId: string) {
    const key =
      "galley.library.edited." +
      encodeURIComponent(projectId) +
      "/" +
      encodeURIComponent("account:" + account);
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), key))
      .not.toBeNull();
  }
  let accountLocalOnly: unknown = [];
  let preferenceLookups = 0;
  let searchPreferenceLookups = 0;
  await page.route("**/auth/project-replicas**", async (route) => {
    if (new URL(route.request().url()).pathname === "/auth/project-replicas") {
      preferenceLookups++;
      const expectedAccount = route.request().headers()[
        "x-galley-expected-account"
      ];
      if (expectedAccount !== undefined) {
        expect(expectedAccount).toBe(testAccount);
        searchPreferenceLookups++;
      }
      await route.fulfill({
        json: { replicas: [], localOnly: accountLocalOnly },
      });
    } else {
      await route.fulfill({ status: 503, json: {} });
    }
  });
  const calls: { input: string[]; purpose: string }[] = [];
  await page.route("**/auth/managed-models/embeddings", async (route) => {
    expect(route.request().headers()["x-galley-expected-account"]).toBe(
      testAccount,
    );
    const body = route.request().postDataJSON() as (typeof calls)[number];
    calls.push(body);
    await route.fulfill({
      json: {
        model: "nomic-local",
        revision: "original",
        embeddings: body.input.map((text) =>
          body.purpose === "query" || text.includes("whale") ? [1, 0] : [0, 1],
        ),
      },
    });
  });

  const localId = await createProject();
  await setEditorText(page, "Device-only heading about migration");
  await expectAccountEdit(localId);
  await page.evaluate((localId) => {
    localStorage.setItem(
      "galley.serverCopy.localOnly.v1",
      JSON.stringify([localId]),
    );
  }, localId);

  const accountId = await createProject();
  await setEditorText(
    page,
    "Device-only preference changed on another browser",
  );

  await expectAccountEdit(accountId);

  const unselectedId = await createProject();
  await setEditorText(page, "Intentionally left out.");
  await expectAccountEdit(unselectedId);

  account = "oidc:other-account";
  const otherId = await createProject();
  await setEditorText(page, "Draft authored by someone else");
  await expectAccountEdit(otherId);
  account = testAccount;

  const oceanId = await createProject();
  await setEditorText(page, "A desert can be cold.");
  await openFilesDock(page);
  await page.getByTestId("new-file-path").fill("/marine-notes.typ");
  await page.getByTestId("add-file").click();
  await setEditorText(page, "The whale breaches near the coast.");

  // Ordinary illustrated projects remain searchable without embedding their assets.
  await page.getByTestId("upload-binary-input").setInputFiles({
    name: "figure.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await expect(
    page.locator(
      '[data-testid="project-binary-file"][data-path="/figure.png"]',
    ),
  ).toBeVisible();
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );

  await expectAccountEdit(oceanId);
  const lookupsBeforeLibrary = preferenceLookups;
  await page.getByTestId("open-library").click();
  await expect
    .poll(() => preferenceLookups)
    .toBeGreaterThan(lookupsBeforeLibrary);
  const passages = page.getByRole("button", { name: "Passages", exact: true });
  const dialog = page.getByRole("dialog", { name: "Search by meaning" });
  const consent = dialog.getByRole("button", { name: "Enable passage search" });
  const query = page.getByRole("searchbox", { name: "Describe a passage" });
  await expect(dialog).toBeHidden();
  await expect(query).toHaveCount(0);
  await page
    .getByTestId("library-search")
    .fill("phrase with no project title match");
  await expect(page.getByTestId("project-card")).toHaveCount(0);
  await page.getByTestId("library-search").fill("");

  const lookupsBeforeOptIn = preferenceLookups;
  await passages.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Device-only projects are excluded");
  await expect(query).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(passages).toBeFocused();
  await passages.click();
  await consent.click();
  await expect(query).toBeFocused();
  const scope = page.locator(".library-semantic summary");
  await expect(scope).toContainText("About 4 passages");
  await scope.click();
  await page
    .getByRole("button", { name: "Clear selection", exact: true })
    .click();
  await page.locator('input[data-project-id="' + oceanId + '"]').check();
  await page.locator('input[data-project-id="' + accountId + '"]').check();
  await expect(scope).toContainText("About 3 passages");
  await query.fill("a marine mammal");
  expect(calls).toEqual([]);
  expect(preferenceLookups).toBe(lookupsBeforeOptIn);

  // The account changes after the library loads. Reject an unreadable
  // preference list before sending anything, then use the fresh valid one.
  accountLocalOnly = [null];
  await page.getByRole("button", { name: "Search passages" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Could not check which projects are device-only",
  );
  expect(calls).toEqual([]);
  accountLocalOnly = [accountId];
  await page.getByRole("button", { name: "Search passages" }).click();
  const results = page.locator(".library-semantic-results");
  const firstMatch = results.getByRole("link").first();
  await expect(firstMatch).toContainText("marine-notes.typ");
  await expect(results).toContainText("The whale breaches near the coast.");
  expect(searchPreferenceLookups).toBe(2);
  expect(
    calls
      .filter((call) => call.purpose === "document")
      .flatMap((call) => call.input),
  ).toHaveLength(2);
  expect(calls).toEqual([
    { input: ["a marine mammal"], purpose: "query" },
    {
      input: expect.arrayContaining([
        "The whale breaches near the coast.",
        "A desert can be cold.",
      ]),
      purpose: "document",
    },
  ]);
  expect(calls.flatMap((call) => call.input)).not.toContain(
    "Device-only heading about migration",
  );
  expect(calls.flatMap((call) => call.input)).not.toContain(
    "Device-only preference changed on another browser",
  );
  expect(calls.flatMap((call) => call.input)).not.toContain(
    "Draft authored by someone else",
  );
  await firstMatch.click();
  await expect(page).toHaveURL(new RegExp("/p/" + oceanId + "#passage"));
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("The whale breaches near the coast.");

  await page.getByTestId("open-library").click();
  await expect(dialog).toBeHidden();
  await passages.click();
  await expect(query).toBeFocused();
  const otherTab = await page.context().newPage();
  await otherTab.goto("/favicon.svg");
  await otherTab.evaluate(
    (id) => localStorage.removeItem("galley.semanticSearch.v1." + id),
    testAccount,
  );
  await expect(consent).toBeVisible();
  await otherTab.close();
  await page.reload();
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(passages).toBeInViewport();
  expect(
    await page.evaluate(() => document.body.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await passages.click();
  await expect(consent).toBeVisible();
  await expect(query).toHaveCount(0);
  await consent.click();
  await expect(query).toBeFocused();
  await expect(
    dialog.getByRole("button", { name: "Search passages" }),
  ).toBeInViewport();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await dialog.getByRole("button", { name: "Turn off passage search" }).click();
  await expect(consent).toBeVisible();
  await dialog.getByRole("button", { name: "Close passage search" }).click();
  await expect(passages).toBeFocused();
  expect(searchPreferenceLookups).toBe(2);
});
