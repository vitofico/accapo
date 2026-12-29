import { expect, test } from "@playwright/test";
import { openFilesDock } from "./files-dock.js";
import { gotoEditor } from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";

const imageFixture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("previews a generated image before adding it to the document", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__GALLEY_CONFIG__", {
      value: { auth: true, managedProvider: { label: "Svincolo" } },
    });
  });
  await page.route("**/auth/me", (route) =>
    route.fulfill({ json: { authenticated: true, userId: "oidc:image-test" } }),
  );
  let includeIllustration = true;
  await page.route("**/auth/managed-models", (route) =>
    route.fulfill({
      json: {
        partial: false,
        models: [
          { id: "terra", upstreamModel: "gpt-6.1-terra", api: "responses" },
          { id: "embedding", upstreamModel: "nomic-embed" },
          {
            id: "cover-art",
            upstreamModel: "gpt-image",
            imageGeneration: true,
          },
          ...(includeIllustration
            ? [
                {
                  id: "illustration",
                  upstreamModel: "gpt-image",
                  imageGeneration: true,
                },
              ]
            : []),
        ],
      },
    }),
  );
  let requests = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/auth/managed-models/images", async (route) => {
    if (!requests) await held;
    expect(route.request().postDataJSON()).toEqual({
      model: ++requests === 1 ? "illustration" : "cover-art",
      prompt: "One blue square",
    });
    return route.fulfill({ contentType: "image/png", body: imageFixture });
  });

  await page.goto("/settings#ai");
  await page
    .getByRole("combobox", { name: "Default image model", exact: true })
    .selectOption("illustration");
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await chooseWorkspaceAction(page, "generate-image");
  const model = page.getByRole("combobox", {
    name: "Image model",
    exact: true,
  });
  await expect(model).toHaveValue("illustration");
  await expect(model.locator("option")).toHaveText([
    "cover-art · gpt-image",
    "illustration · gpt-image",
  ]);
  await page.getByLabel("Describe the image").fill("One blue square");
  await page
    .getByRole("button", { name: "Generate image", exact: true })
    .click();
  // The seconds pass on screen only: the status region is read aloud once.
  const waiting = page.getByRole("status").filter({ hasText: "Generating…" });
  await expect(waiting.locator("xpath=..")).toContainText(/[2-9]s/);
  await expect(waiting).toHaveText("Generating…");
  release();
  const preview = page.getByRole("img", { name: "Generated image preview" });
  await expect(preview).toBeVisible();
  await expect
    .poll(() =>
      preview.evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(editor).not.toContainText("one-blue-square.png");
  await expect(page.getByText("File · one-blue-square.png")).toBeVisible();
  await page.getByRole("button", { name: "Enlarge preview" }).click();
  await expect(
    page.getByRole("dialog", { name: "Draft preview" }).getByRole("img"),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: "Discard image" }).click();
  await expect(preview).toHaveCount(0);
  await model.selectOption("cover-art");
  await page
    .getByRole("button", { name: "Generate image", exact: true })
    .click();
  await expect(preview).toBeVisible();
  await page
    .getByLabel("Alt text", { exact: true })
    .fill('A "blue" square\nWith a \\ edge');
  await page
    .getByLabel("Caption (optional)")
    .fill('A plain #example["caption"]\nSecond line');
  await expect(
    page.getByRole("img", { name: /A "blue" square/ }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Insert figure", exact: true })
    .click();
  await expect(editor).toContainText(
    'image("/plain-example-caption-second.png"',
  );
  await expect(editor).toContainText(
    String.raw`alt: "A \"blue\" square\nWith a \\ edge"`,
  );
  await expect(editor).toContainText(
    String.raw`caption: text("A plain #example[\"caption\"]\nSecond line")`,
  );
  await expect(page.getByTestId("generated-image-panel")).toHaveCount(0);
  await page.goto("/settings#ai");
  await expect(
    page.getByRole("combobox", { name: "Default image model", exact: true }),
  ).toHaveValue("illustration");

  // The saved route has gone away. Require a deliberate one-time choice.
  includeIllustration = false;
  await gotoEditor(page);
  await chooseWorkspaceAction(page, "generate-image");
  await expect(page.getByText(/saved image model .*unavailable/)).toBeVisible();
  await expect(page.getByLabel("Describe the image")).toHaveCount(0);
  expect(requests).toBe(2);
  const useOnce = page.getByRole("button", {
    name: "Use cover-art · gpt-image once",
  });
  await useOnce.click();
  await expect(
    page.getByText("Using cover-art · gpt-image.", { exact: false }),
  ).toBeVisible();
  await expect(model).toHaveCount(0);
  await page.getByLabel("Describe the image").fill("One blue square");
  await page
    .getByRole("button", { name: "Generate image", exact: true })
    .click();
  await expect(preview).toBeVisible();
  await expect(page.getByLabel("Alt text", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Caption (optional)")).toHaveValue("");
  expect(requests).toBe(3);
  await page.getByRole("button", { name: "Edit prompt" }).click();
  await expect(useOnce).toBeVisible();
  await page.goto("/settings#ai");
  const saved = page.getByRole("combobox", {
    name: "Default image model",
    exact: true,
  });
  await expect(saved).toHaveValue("illustration");
  await saved.selectOption("");
  await gotoEditor(page);
  await chooseWorkspaceAction(page, "generate-image");
  await expect(page.getByLabel("Describe the image")).toBeVisible();
  await expect(useOnce).toHaveCount(0);
});

test("uses the configured direct image model and shared preview", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__GALLEY_CONFIG__", {
      value: { auth: true, managedProvider: { label: "Svincolo" } },
    });
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "openai-compatible",
        label: "Custom provider",
        baseUrl: `${location.origin}/custom-provider/v1`,
        model: "custom-text",
        imageModel: "custom-image",
        isLocal: false,
        transport: { mode: "direct", apiKey: "test-image-key" },
      }),
    );
  });
  await page.route("**/auth/me", (route) =>
    route.fulfill({ json: { authenticated: true, userId: "oidc:image-test" } }),
  );
  let managedRequests = 0;
  await page.route("**/auth/managed-models*", (route) => {
    managedRequests += 1;
    return route.fulfill({ status: 500 });
  });
  await page.route("**/custom-provider/v1/images/generations", (route) => {
    expect(route.request().headers().authorization).toBe(
      "Bearer test-image-key",
    );
    expect(route.request().postDataJSON()).toEqual({
      model: "custom-image",
      prompt: "One red square",
    });
    return route.fulfill({
      json: { data: [{ b64_json: imageFixture.toString("base64") }] },
    });
  });

  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await chooseWorkspaceAction(page, "generate-image");
  await expect(
    page.getByText("Using custom-image.", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText(
      `Accapo sends your prompt directly to ${new URL(page.url()).host}.`,
      { exact: false },
    ),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Image model" })).toHaveCount(
    0,
  );
  await page.getByLabel("Describe the image").fill("One red square");
  await page
    .getByRole("button", { name: "Generate image", exact: true })
    .click();
  await expect(
    page.getByRole("img", { name: "Generated image preview" }),
  ).toBeVisible();
  const panel = page.getByTestId("generated-image-panel");
  await expect(
    panel.getByRole("heading", { name: "Review figure" }),
  ).toBeFocused();
  await expect(
    panel
      .getByRole("status")
      .filter({ hasText: "The image is ready to review." }),
  ).toHaveCount(1);
  await expect(editor).not.toContainText("one-red-square.png");
  await page.getByText("File · one-red-square.png").click();
  await page.getByLabel("Image filename").fill("Red tile.jpg");
  await page.getByLabel("Alt text", { exact: true }).fill("A red square");
  await page.getByLabel("Caption (optional)").fill("Sample caption");
  // Another attempt at the image keeps what the author wrote for this one.
  await page.getByRole("button", { name: "Edit prompt" }).click();
  await page.getByRole("button", { name: "Regenerate image" }).click();
  await expect(page.getByLabel("Caption (optional)")).toHaveValue(
    "Sample caption",
  );
  await expect(panel.getByLabel("Alt text")).toHaveValue("A red square");
  const check = panel.getByText("Written for the previous image.");
  await expect(check).toBeVisible();
  await panel.getByLabel("Alt text").fill("A red square.");
  await expect(check).toHaveCount(0);
  await panel.getByLabel("Alt text").fill("A red square");
  await page
    .getByRole("button", { name: "Insert figure", exact: true })
    .click();
  await expect(editor).toContainText(
    'image("/red-tile.png", alt: "A red square")',
  );
  await expect(editor).toContainText('caption: text("Sample caption")');
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/);
  // An equal name must never replace a previously inserted asset.
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await chooseWorkspaceAction(page, "generate-image");
  await page.getByLabel("Describe the image").fill("One red square");
  await page
    .getByRole("button", { name: "Generate image", exact: true })
    .click();
  await page.getByLabel("Caption (optional)").fill("Red tile");
  await page
    .getByRole("button", { name: "Insert figure", exact: true })
    .click();
  await expect(editor).toContainText('image("/red-tile-1.png")');
  await openFilesDock(page);
  for (const name of ["red-tile.png", "red-tile-1.png"]) {
    await expect(
      page.locator(`[data-testid="project-binary-file"][data-path="/${name}"]`),
    ).toBeVisible();
  }
  expect(managedRequests).toBe(0);
});

test("Illustrate preserves prose, retries captions independently and inserts in one undo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() =>
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "openai-compatible",
        label: "Fixture",
        baseUrl: location.origin + "/illustrate/v1",
        model: "vision",
        imageModel: "art",
        isLocal: false,
        transport: { mode: "direct", apiKey: "fixture" },
      }),
    ),
  );
  const images: string[] = [],
    text: string[] = [];
  let altText = "Two arrows";
  await page.route("**/illustrate/v1/images/generations", (route) => {
    images.push(route.request().postDataJSON().prompt);
    return route.fulfill({
      json: { data: [{ b64_json: imageFixture.toString("base64") }] },
    });
  });
  await page.route("**/illustrate/v1/chat/completions", (route) => {
    text.push(route.request().postData()!);
    const content =
      text.length === 1
        ? "white"
        : text.length === 2
          ? "invalid"
          : JSON.stringify({
              caption: "Velocity in motion",
              altText,
            });
    return route.fulfill({
      json: {
        id: "test",
        model: "vision",
        created: 1,
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
      },
    });
  });
  await gotoEditor(page);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    "Velocity changes. More context.\n\nPrivate note.",
  );
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowRight");
  const illustrate = page.locator(".cm-comment-bubble").getByText("Illustrate");
  await illustrate.click();
  const panel = page.getByTestId("generated-image-panel");
  const excerpt = panel.getByLabel(/Based on your selection/);
  await expect(excerpt).toHaveValue("Velocity");
  // Only an edited excerpt is a draft worth asking about.
  await excerpt.fill("Velocity and time");
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Continue editing" }).click();
  await excerpt.fill("Velocity");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await illustrate.click();
  await expect(excerpt).toHaveValue("Velocity");
  await panel
    .getByRole("button", { name: "Check vision for captions" })
    .click();
  const optIn = panel.getByRole("checkbox", {
    name: "Draft caption and alt text",
  });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  await panel
    .getByRole("button", { name: "Generate image", exact: true })
    .click();
  await expect(panel.getByRole("alert")).toContainText("Could not draft");
  await expect(panel.getByText("File · velocity.png")).toBeVisible();
  await panel
    .getByRole("button", { name: "Draft caption and alt text" })
    .click();
  await expect(panel.getByLabel("Caption (optional)")).toHaveValue(
    "Velocity in motion",
  );
  await expect(panel.getByLabel("Alt text")).toHaveValue("Two arrows");
  expect(images).toHaveLength(1);
  expect(images[0]).toContain("Velocity");
  expect(text).toHaveLength(3);
  expect(text[2]).toContain("Velocity");
  expect([...images, ...text].join("")).not.toContain("Private note");
  // A new image keeps an edited caption; only the drafted alt text is redrafted.
  await panel.getByLabel("Caption (optional)").fill("Velocity in motion.");
  altText = "Three arrows";
  await panel.getByRole("button", { name: "Edit prompt" }).click();
  await panel.getByRole("button", { name: "Regenerate image" }).click();
  await expect(panel.getByLabel("Alt text")).toHaveValue("Three arrows");
  await expect(panel.getByLabel("Caption (optional)")).toHaveValue(
    "Velocity in motion.",
  );
  await panel.getByRole("button", { name: "Insert figure" }).click();
  await expect(editor).toContainText("Velocity changes. More context.");
  await expect(editor).toContainText(
    'image("/velocity-motion.png", alt: "Three arrows")',
  );
  await expect(editor).toContainText('caption: text("Velocity in motion.")');
  const content = await editor.innerText();
  expect(content.indexOf("#figure")).toBeGreaterThan(
    content.indexOf("More context."),
  );
  expect(content.indexOf("#figure")).toBeLessThan(
    content.indexOf("Private note."),
  );
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).not.toContainText("#figure");
  await expect(editor).toContainText("Velocity changes. More context.");
});
