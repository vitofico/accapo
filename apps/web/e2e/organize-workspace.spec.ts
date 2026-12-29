import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

async function setup(
  page: Page,
  source: string,
  { recover = false, comment = false } = {},
) {
  const requests: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem("galley.agentAcceptanceMode.organize", "auto");
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "openai-compatible",
        label: "Fixture",
        model: "planner",
        baseUrl: location.origin + "/organizer/v1",
        isLocal: false,
        transport: { mode: "direct", apiKey: "fixture" },
      }),
    );
  });
  await page.route("**/organizer/v1/chat/completions", (route) => {
    requests.push(route.request().postData()!);
    const plan = JSON.stringify({
      moves: [],
      sections: [
        {
          from: "/main.typ",
          heading: "= Findings",
          to: "/sections/findings.typ",
        },
      ],
    });
    const content = !recover
      ? plan
      : requests.length === 1
        ? '{"moves":[],"sections":[{"from":"main.typ","heading":"= Invented","to":"findings.typ"}]}'
        : "Here is the plan.\n```json\n" +
          plan
            .replace("/main.typ", "./main.typ")
            .replace("= Findings", "Findings")
            .replace("/sections/", "sections/") +
          "\n```";
    return route.fulfill({
      json: {
        id: "fixture",
        object: "chat.completion",
        created: 1,
        model: "planner",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      },
    });
  });
  await gotoEditor(page, { id: "organize" });
  const editor = page.getByTestId("editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(source);
  await expect(editor).toContainText("Findings");
  await expect(page.getByTestId("status")).toContainText("page(s)", {
    timeout: 60_000,
  });
  if (comment) {
    const dismiss = page.getByTestId("transient-storage-dismiss");
    if (await dismiss.isVisible()) await dismiss.click();
    await editor.getByText("Observation", { exact: true }).dblclick();
    await page.getByTestId("comment-add").click();
    await page
      .getByTestId("comment-create-input")
      .fill("Private reviewer note");
    await page.getByTestId("comment-create-submit").click();
    await expect(page.locator(".cm-comment-highlight")).toHaveText(
      "Observation",
    );
  }
  await openFilesDock(page);
  const open = page.getByRole("button", { name: "Organize workspace…" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Organize workspace" });
  const suggest = dialog.getByRole("button", { name: "Suggest organization" });
  await expect(suggest).toBeVisible();
  expect(requests).toHaveLength(0);
  if (recover)
    await dialog.getByLabel("Organization style").selectOption("academic");
  await suggest.click();
  return { requests, editor, dialog, open, suggest };
}

test("Show authorship distinguishes generated syntax from a commented passage after extraction and Undo", async ({
  page,
}) => {
  const { dialog, requests, editor } = await setup(
    page,
    "Opening\n\n= Findings\n\nObservation",
    { comment: true },
  );
  await dialog
    .getByRole("button", { name: "Apply organization" })
    .click({ timeout: 60000 });
  expect(requests[0]).not.toContain("Private reviewer note");
  await page.getByTestId("palette-button").click();
  await page.locator('[data-command-id="show-authorship"]').click();
  const generated = editor.locator('[data-author-kind="agent"]');
  await expect(generated.first()).toBeVisible();
  await expect(editor).toContainText("#include");
  await openFilesDock(page);
  await page
    .locator('[data-testid="project-file"][data-path="/sections/findings.typ"]')
    .click();
  await expect(page.locator(".cm-comment-highlight")).toHaveText("Observation");
  // A single-author file uses the legend without tinting every character.
  const legend = page.getByRole("group", { name: "Authorship" });
  await expect(legend).toContainText("Editor");
  await expect(legend).not.toContainText("Agent");
  await expect(generated).toHaveCount(0);
  await page.getByRole("button", { name: "Undo organization" }).click();
  await expect(page.getByTestId("project-file")).toHaveCount(1);
  await expect(editor).toContainText("Observation");
  await expect(generated).toHaveCount(0);
  await expect(page.locator(".cm-comment-highlight")).toHaveText("Observation");
  await page.locator(".cm-comment-gutter-marker").click();
  await expect(page.getByTestId("comment-thread-card")).toContainText(
    "Private reviewer note",
  );
});

test("an invalid academic plan gives a safe reason and a user-triggered retry with a private backup", async ({
  page,
}) => {
  const { dialog, requests, editor } = await setup(
    page,
    "= Findings\nPrivate draft",
    { recover: true },
  );
  await expect(dialog.getByRole("alert")).toContainText(
    "Section 1 does not match",
  );
  await expect(dialog).not.toContainText("Invented");
  await expect(
    dialog.getByRole("button", { name: "Use local suggestions" }),
  ).toBeVisible();
  expect(requests).toHaveLength(1);
  await dialog.getByRole("button", { name: "Retry AI plan" }).click();
  await expect(dialog.getByText("Integrity checks passed")).toBeVisible({
    timeout: 60000,
  });
  expect(requests).toHaveLength(2);
  expect(requests[1]).toContain("at most five");
  expect(requests[1]).not.toContain("Invented");
  const checkbox = dialog.getByRole("checkbox", { name: /Include comments/ });
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  const download = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: /Download original workspace/ })
    .click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("before-organization-with-history.tar");
  expect(await readFile(await file.path(), "utf8")).toContain(
    "accapo.collaboration/v1",
  );
  await dialog.getByRole("button", { name: "Reject" }).click();
  await expect(editor).toContainText("Private draft");
  expect(requests).toHaveLength(2);
});

test("organization requires review even in Auto, rechecks custom paths and supports Undo", async ({
  page,
}) => {
  const { requests, editor, dialog, open, suggest } = await setup(
    page,
    "= Findings\n" + "Sample ".repeat(36) + "PrivateTail",
  );
  const apply = dialog.getByRole("button", { name: "Apply organization" });
  await expect(apply).toBeEnabled({ timeout: 60_000 });
  await expect(dialog.getByText("Integrity checks passed")).toBeVisible();
  await expect(dialog).toContainText(
    "Reconstructed 1 original text file exactly.",
  );
  await expect(dialog).toContainText(
    "Tested Apply and Undo on a private copy.",
  );
  const downloaded = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: /Download original workspace/ })
    .click();
  const backup = await downloaded;
  expect(backup.suggestedFilename()).toBe("before-organization.tar");
  const archive = await readFile(await backup.path(), "utf8");
  expect(archive).toContain(
    "= Findings\n" + "Sample ".repeat(36) + "PrivateTail",
  );
  expect(archive).not.toContain("sections/findings.typ");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("Findings");
  expect(requests[0]).not.toContain("PrivateTail");
  await expect(editor).toContainText("PrivateTail");
  await dialog.getByRole("button", { name: "Reject" }).click();
  await expect(page.getByTestId("project-file")).toHaveCount(1);
  await open.click();
  await suggest.click();
  await expect(apply).toBeEnabled({ timeout: 60_000 });
  const destination = dialog.getByLabel(/Destination for/);
  await destination.fill("/main.typ");
  await expect(apply).toHaveCount(0);
  await dialog.getByText("Check changes").click();
  await expect(dialog.getByRole("alert")).toContainText(/already in use/i);
  await destination.fill("/results/key-results.typ");
  await dialog.getByText("Check changes").click();
  await expect(apply).toBeEnabled({ timeout: 60_000 });
  await dialog.getByText("Compare file trees").click();
  await expect(dialog.locator(".organization-trees")).toContainText(
    "key-results.typ",
  );
  await dialog.getByText("New · /results/key-results.typ").click();
  await expect(dialog.locator(".diff-body")).toContainText("PrivateTail");
  expect(requests).toHaveLength(2);
  await apply.click();
  await expect(editor).toContainText('#include "results/key-results.typ"');
  await expect(page.getByTestId("project-file")).toHaveCount(2);
  await page.getByRole("button", { name: "Undo organization" }).click();
  await expect(editor).toContainText("PrivateTail");
  await expect(page.getByTestId("project-file")).toHaveCount(1);
});

test("a section with a parent variable stays in place if its extraction fails to compile", async ({
  page,
}) => {
  const { dialog, editor } = await setup(
    page,
    '#let fact = "Original"\n= Findings\n#fact',
  );
  await expect(dialog.getByRole("alert")).toContainText(/does not compile/, {
    timeout: 60_000,
  });
  await expect(dialog.getByText("Apply organization")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(editor).toContainText("#fact");
  await expect(page.getByTestId("project-file")).toHaveCount(1);
});

test("remembering an accepted layout only sends its conventions when requested", async ({
  page,
}) => {
  const { dialog, requests, open } = await setup(
    page,
    "= Findings\nDraft results",
  );
  const remember = dialog.getByLabel(
    "Remember this layout and check for changes",
  );
  await expect(remember).not.toBeChecked({ timeout: 60_000 });
  await dialog.getByLabel(/Destination for/).fill("/chapters/key-findings.typ");
  await dialog.getByText("Check changes").click();
  await remember.check();
  await expect(dialog.getByText("/chapters", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Apply organization" }).click();
  await expect(
    page.getByRole("button", { name: "Undo organization" }),
  ).toBeVisible();
  await page.reload();
  await openFilesDock(page);
  await open.click();
  const context = dialog.getByText("Review the project context", {
    exact: false,
  });
  await context.click();
  await expect(dialog.locator("pre")).not.toContainText('"conventions"');
  await dialog.getByLabel("Include saved conventions in this request").check();
  await expect(dialog.locator("pre")).toContainText('"sections": "/chapters"');
  await dialog.getByRole("button", { name: "Maintenance" }).click();
  await dialog.getByText("Edit conventions").click();
  await expect(dialog.getByLabel("Sections folder")).toHaveValue("/chapters");
  await expect(dialog.getByLabel("Filename style")).toHaveValue("kebab");
  expect(requests).toHaveLength(1);
});

test("ongoing checks detect duplicate uploads and propose local moves without a model", async ({
  page,
}) => {
  const modelRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") modelRequests.push(request.url());
  });
  const button = page.getByRole("button", { name: /Organize workspace/ });
  const dialog = page.getByRole("dialog", { name: "Organize workspace" });
  await gotoEditor(page, { id: "local-maintenance" });
  await expect(page.getByTestId("status")).toContainText("page(s)", {
    timeout: 60_000,
  });
  await openFilesDock(page);
  await button.click();
  await dialog.getByText("Set up ongoing checks").click();
  await dialog.getByLabel("Figures folder").fill("/illustrations");
  await dialog.getByLabel("Filename style").selectOption("snake");
  await dialog.getByText("Save conventions").click();
  await expect(dialog.getByText(/Ongoing checks are on/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const buffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  for (const name of ["My Figure.png", "Extra Copy.png"]) {
    await page
      .getByTestId("upload-binary-input")
      .setInputFiles({ name, buffer, mimeType: "image/png" });
    await expect(
      page.locator(`[data-testid="project-binary-file"][data-path="/${name}"]`),
    ).toBeVisible();
  }
  await expect(button).toContainText("2 suggestions · 1 duplicate group");
  await button.click();
  await dialog.getByText("Duplicate files (1 group)").click();
  await expect(dialog.getByText("/Extra Copy.png")).toBeVisible();
  await expect(dialog.getByText("/My Figure.png")).toBeVisible();
  await dialog.getByRole("button", { name: "Review 2 suggestions" }).click();
  const apply = dialog.getByRole("button", { name: "Apply organization" });
  await expect(apply).toBeEnabled({ timeout: 60_000 });
  await expect(dialog).toContainText("Verified 2 assets by size and SHA-256.");
  const downloaded = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: /Download original workspace/ })
    .click();
  const archive = await readFile(await (await downloaded).path());
  expect(archive.includes(buffer)).toBe(true);
  expect(archive.includes("My Figure.png")).toBe(true);
  expect(archive.includes("Extra Copy.png")).toBe(true);
  await expect(dialog.getByLabel("Destination for /My Figure.png")).toHaveValue(
    "/illustrations/my_figure.png",
  );
  await apply.click();
  await expect(page.getByTestId("project-binary-file")).toHaveCount(2);
  await expect(button).toContainText("1 duplicate group");
  await expect(button).not.toContainText("suggestions");
  await page.getByRole("button", { name: "Undo organization" }).click();
  await expect(button).toContainText("2 suggestions");
  await button.click();
  await dialog.getByText("Edit conventions").click();
  await dialog.getByText("Forget and stop checks").click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(button).not.toContainText("duplicate");
  expect(modelRequests).toEqual([]);
});

test("the project threshold catches a growing section after an editing pause", async ({
  page,
}) => {
  await gotoEditor(page, { id: "long-section" });
  await expect(page.getByTestId("status")).toContainText("page(s)", {
    timeout: 60_000,
  });
  await openFilesDock(page);
  const open = page.getByRole("button", { name: /^Organize workspace/ });
  const dialog = page.getByRole("dialog", { name: "Organize workspace" });
  await open.click();
  await dialog.getByText("Set up ongoing checks").click();
  await dialog.getByLabel("Sections folder").fill("/chapters");
  await dialog.getByLabel("Minimum section lines").fill("20");
  await dialog.getByText("Save conventions").click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByTestId("contents-toggle").click();
  const editor = page.getByTestId("editor").locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    "= Introduction\nHello\n\n= Findings // editor note\n" +
      "A line.\n".repeat(20),
  );
  await expect(page.getByTestId("contents-toggle")).toHaveAttribute(
    "aria-description",
    "1 suggestion",
    { timeout: 10000 },
  );
  await openFilesDock(page);
  await open.click();
  await dialog.getByRole("button", { name: "Review 1 suggestion" }).click();
  await expect(dialog.getByLabel(/Destination for/)).toHaveValue(
    "/chapters/Findings.typ",
  );
  await expect(dialog.getByText("Apply organization")).toBeEnabled({
    timeout: 60_000,
  });
  await dialog.getByText("Reject").click();
  await expect(editor).toContainText("editor note");
  await gotoEditor(page, { id: "other-project" });
  await openFilesDock(page);
  await open.click();
  await expect(dialog.getByText("Set up ongoing checks")).toBeVisible();
  await expect(dialog.getByText("/chapters", { exact: true })).toHaveCount(0);
});

test("Stop ends a running check and keeps the edited plan on screen", async ({
  page,
}) => {
  const { dialog } = await setup(page, "= Findings\nDraft results");
  const apply = dialog.getByRole("button", { name: "Apply organization" });
  await expect(apply).toBeEnabled({ timeout: 60_000 });
  const destination = dialog.getByLabel(/Destination for/);
  await destination.fill("/results/mine.typ");
  const check = dialog.getByRole("button", { name: "Check changes" });
  const stop = dialog.getByRole("button", { name: "Stop", exact: true });
  // Pressed as soon as it shows, by pointer and by keyboard: the check is fast.
  for (const how of ["click", "Escape"] as const) {
    await dialog.evaluate((node, how) => {
      const observer = new MutationObserver(() => {
        const button = [...node.querySelectorAll("footer button")].find(
          (item) => item.textContent === "Stop",
        ) as HTMLButtonElement | undefined;
        if (!button) return;
        observer.disconnect();
        if (how === "click") button.click();
        else
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
          );
        node.setAttribute("data-stopped", how);
      });
      observer.observe(node, { subtree: true, childList: true, characterData: true });
    }, how);
    await check.click();
    await expect(dialog).toHaveAttribute("data-stopped", how);
    await expect(stop).toHaveCount(0);
    await expect(destination).toHaveValue("/results/mine.typ");
    await expect(apply).toHaveCount(0);
  }
  await check.click();
  await expect(apply).toBeEnabled({ timeout: 60_000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
