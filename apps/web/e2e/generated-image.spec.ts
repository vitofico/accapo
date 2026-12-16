import { expect, test } from "@playwright/test";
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
  await page.route("**/auth/managed-models/images", (route) => {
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
  await chooseWorkspaceAction(page, "generate-figure");
  await page.getByRole("tab", { name: "Generate an image" }).click();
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
  const preview = page.getByRole("img", { name: "Generated image preview" });
  await expect(preview).toBeVisible();
  await expect
    .poll(() =>
      preview.evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(editor).not.toContainText("generated-image.png");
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
  await page.getByRole("button", { name: "Insert image", exact: true }).click();
  await expect(editor).toContainText("generated-image.png");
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
  await chooseWorkspaceAction(page, "generate-figure");
  await page.getByRole("tab", { name: "Generate an image" }).click();
  await expect(page.getByText(/saved image model .*unavailable/)).toBeVisible();
  await expect(page.getByLabel("Describe the image")).toHaveCount(0);
  expect(requests).toBe(2);
  const useOnce = page.getByRole("button", { name: "Use cover-art · gpt-image once" });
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
  await expect(useOnce).toBeVisible();
  await page.goto("/settings#ai");
  const saved = page.getByRole("combobox", { name: "Default image model", exact: true });
  await expect(saved).toHaveValue("illustration");
  await saved.selectOption("");
  await gotoEditor(page);
  await chooseWorkspaceAction(page, "generate-figure");
  await page.getByRole("tab", { name: "Generate an image" }).click();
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
  await chooseWorkspaceAction(page, "generate-figure");
  await page.getByRole("tab", { name: "Generate an image" }).click();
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
  await expect(editor).not.toContainText("generated-image.png");
  await page.getByLabel("Alt text", { exact: true }).fill("A red square");
  await page.getByLabel("Caption (optional)").fill("Sample caption");
  await page.getByRole("button", { name: "Insert image", exact: true }).click();
  await expect(editor).toContainText(
    'image("/generated-image.png", alt: "A red square")',
  );
  await expect(editor).toContainText('caption: text("Sample caption")');
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/);
  expect(managedRequests).toBe(0);
});
