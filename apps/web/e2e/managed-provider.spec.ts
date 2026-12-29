import { expect, test } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";

const liveModels = [
  { id: "gpt-6.1-terra", upstreamModel: "gpt-6.1-terra", api: "responses" },
  { id: "high", upstreamModel: "claude-opus-5-5", api: "messages" },
  { id: "low", upstreamModel: "claude-sonnet-5-5", api: "messages" },
  { id: "medium", upstreamModel: "gpt-6.2-sol", api: "responses" },
  { id: "cover-art", upstreamModel: "gpt-image-1", imageGeneration: true },
  { id: "illustration", upstreamModel: "gpt-image-1", imageGeneration: true },
  { id: "embedding", upstreamModel: "embedding" },
];

test("connects to Svincolo, discovers models, and switches without networking choices", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(window, "__GALLEY_CONFIG__", {
      value: { auth: true, managedProvider: { label: "Svincolo" } },
    });
  });
  await page.route("**/auth/me", (route) =>
    route.fulfill({
      json: { authenticated: true, userId: "oidc:managed-ai-test" },
    }),
  );
  let models = liveModels;
  let catalogRequests = 0;
  await page.route("**/auth/managed-models", async (route) => {
    if (++catalogRequests === 1) {
      await route.fulfill({ status: 502, json: { error: "Unavailable" } });
      return;
    }
    await route.fulfill({ json: { models, partial: false } });
  });
  let calls = 0;
  await page.route("**/auth/managed-models/forward/messages", async (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.postDataJSON()).toMatchObject({ model: "high" });
    if (++calls === 1) {
      await route.fulfill({
        status: 503,
        json: { type: "error", error: { type: "overloaded_error", message: "Capacity reached" } },
      });
      return;
    }
    if (calls === 2) {
      await route.fulfill({
        json: {
          id: "msg_text", type: "message", role: "assistant", model: "high",
          content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", stop_sequence: null,
          usage: { input_tokens: 4, output_tokens: 1 },
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "high",
        content: [{ type: "tool_use", id: "tool_check", name: "connection_check", input: { ok: true } }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 4, output_tokens: 1 },
      },
    });
  });

  await page.goto("/settings#ai");
  const model = page.getByRole("combobox", { name: "Text model", exact: true });
  const imageModel = page.getByRole("combobox", {
    name: "Default image model",
    exact: true,
  });
  const useModel = page.getByRole("button", { name: "Use this text model" });
  const current = page.getByTestId("settings-provider-current");
  await expect(page.getByRole("alert")).toHaveText(
    "Could not connect to Svincolo.",
  );
  await expect(model).toHaveCount(0);
  await page.getByRole("button", { name: "Retry connection" }).click();
  await expect(model.locator("option")).toHaveText([
    "Choose a text model",
    "GPT-6.1 Terra",
    "High · Claude Opus 5.5",
    "Low · Claude Sonnet 5.5",
    "Medium · GPT-6.2 Sol",
  ]);
  await expect(imageModel.locator("option")).toHaveText([
    "Automatic",
    "cover-art · gpt-image-1",
    "illustration · gpt-image-1",
  ]);
  await imageModel.selectOption("illustration");
  await expect(current).toHaveText("Demo (offline)");
  await expect(useModel).toBeDisabled();
  await expect(page.getByTestId("provider-mode")).toHaveCount(0);
  await model.selectOption("high");
  await useModel.click();
  await expect(page.getByRole("alert")).toContainText(
    /Could not use High · Claude Opus 5\.5.*Capacity reached/,
  );
  await expect(current).toHaveText("Demo (offline)");
  await useModel.click();
  await expect(page.getByRole("alert")).toHaveText(
    "High · Claude Opus 5.5 answered but cannot use tools, which the agent needs. Choose another model.",
  );
  await expect(current).toHaveText("Demo (offline)");
  await useModel.click();
  await expect(current).toHaveText("High · Claude Opus 5.5");
  await page.reload();
  await expect(model).toHaveValue("high");
  await expect(imageModel).toHaveValue("illustration");
  await expect(current).toHaveText("High · Claude Opus 5.5");

  // Changing only whether to remember it needs no second billed test.
  const remember = page.getByRole("checkbox", { name: "Remember on this device" });
  const saveChoice = page.getByRole("button", { name: "Save choice" });
  await expect(page.getByRole("button", { name: "Text model connected" })).toBeDisabled();
  await remember.uncheck();
  await saveChoice.click();
  await expect(page.getByTestId("settings-provider-saved")).toContainText("until reload");
  await expect(page.getByRole("button", { name: "Text model connected" })).toBeDisabled();
  await remember.check();
  await saveChoice.click();
  await expect(page.getByTestId("settings-provider-saved")).toContainText("Saved");
  expect(calls).toBe(3);

  models = liveModels.filter(
    (entry) => entry.id !== "high" && entry.id !== "illustration",
  );
  await page.getByRole("button", { name: "Refresh models" }).click();
  await expect(
    page.getByText("Your saved text model is unavailable.", { exact: false }),
  ).toBeVisible();
  await expect(model).toHaveValue("");
  await expect(imageModel).toHaveValue("illustration");
  await expect(page.getByText("Your saved image model is unavailable.")).toBeVisible();
  await expect(page.getByText(/even for a temporary text connection/)).toBeVisible();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new Error("denied"); };
  });
  await imageModel.selectOption("cover-art");
  await expect(page.getByText(/Could not confirm the image preference/)).toBeVisible();
  await expect(imageModel).toHaveValue("illustration");
  await page.reload();
  await expect(imageModel).toHaveValue("illustration");

  await page.getByRole("button", { name: "Set up a custom provider" }).click();
  await expect(page.getByTestId("provider-baseurl")).toBeVisible();
  await expect(page.getByTestId("provider-mode")).toBeHidden();
  await page.getByText("Advanced connection settings", { exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Use a proxy server" }),
  ).toBeVisible();
});

test("direct discovery separates text from image models and saves the advertised text API", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "__GALLEY_CONFIG__", {
      value: { auth: true, managedProvider: { label: "Svincolo" } },
    });
  });
  await page.route("**/auth/me", (route) => route.fulfill({ json: {
    authenticated: true, userId: "oidc:custom-provider-test",
  } }));
  await page.route("**/auth/managed-models", (route) => route.fulfill({ json: {
    models: [], partial: false,
  } }));
  let multipleImages = false;
  await page.route("https://models.example/v1/models", (route) => route.fulfill({ json: {
    svincolo: { api_version: 1 },
    data: [
      { id: "write", surfaces: { responses: "raw" } },
      { id: "chat", surfaces: { chat: "raw" } },
      { id: "draw", surfaces: { images: "raw" } },
      ...(multipleImages ? [{ id: "draw-fast", surfaces: { images: "raw" } }] : []),
      { id: "vectors", surfaces: { embeddings: "raw" } },
    ],
  } }));
  await page.goto("/settings");
  await page.getByRole("button", { name: "Set up a custom provider" }).click();
  await page.getByTestId("provider-baseurl").fill("https://models.example/v1");
  await expect(page.getByTestId("provider-save")).toBeDisabled();
  await page.getByRole("button", { name: "Connect and load models" }).click();
  const text = page.getByRole("combobox", { name: "Text model", exact: true });
  await expect(text.getByRole("option")).toHaveText(["Choose a text model", "write", "chat"]);
  await expect(page.getByText("Image model draw")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Image model" })).toHaveCount(0);
  await text.selectOption("write");
  await page.getByTestId("provider-save").click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("galley.provider")!));
  expect(saved).toMatchObject({ model: "write", imageModel: "draw", responsesApi: true });
  await page.reload();
  await expect(page.getByTestId("provider-model")).toHaveValue("write");
  await expect(page.getByText("Image model draw")).toBeVisible();

  multipleImages = true;
  await page.getByRole("button", { name: "Connect and load models" }).click();
  const image = page.getByRole("combobox", { name: "Image model" });
  await expect(image.getByRole("option")).toHaveText([
    "Choose an image model (optional)", "draw", "draw-fast",
  ]);
  await expect(image).toHaveValue("draw");
  await image.selectOption("draw-fast");
  await expect(text).toHaveValue("write");
  await page.getByTestId("provider-save").click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("galley.provider")!)))
    .toMatchObject({ model: "write", imageModel: "draw-fast", responsesApi: true });
});

test("the editor lists the catalog and switches from Terra to Anthropic Messages", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const proxyUrl = `${location.origin}/auth/managed-models`;
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "openai-compatible",
        label: "GPT-6.1 Terra",
        baseUrl: proxyUrl,
        model: "gpt-6.1-terra",
        isLocal: false,
        responsesApi: true,
        transport: { mode: "proxy", proxyUrl, upstreamId: "managed-model" },
      }),
    );
  });
  let partial = true;
  await page.route("**/auth/managed-models", (route) =>
    route.fulfill({ json: { models: liveModels, partial } }),
  );
  await page.route("**/auth/managed-models/forward/messages", (route) =>
    route.fulfill({
      status: 503,
      json: { error: { message: "Test fixture does not run inference" } },
    }),
  );
  await gotoEditor(page);
  await openAgentPanel(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await page.getByTestId("agent-overflow-button").click();
  const menu = page.getByTestId("agent-model-button");
  await expect(menu).toContainText("GPT-6.1 Terra");
  await menu.click();
  const warning = page.getByText(/Some routes are unavailable/);
  await expect(warning).toBeVisible();
  await menu.click();
  partial = false;
  await menu.click();
  await expect(
    page.getByRole("option", { name: "Medium · GPT-6.2 Sol" }),
  ).toBeVisible();
  await expect(warning).toHaveCount(0);
  await expect(
    page.getByRole("option", { name: /embedding|cover-art|illustration/ }),
  ).toHaveCount(0);
  await page.getByRole("option", { name: "Low · Claude Sonnet 5.5" }).click();
  await expect(menu).toContainText("Low · Claude Sonnet 5.5");
  const request = page.waitForRequest(
    "**/auth/managed-models/forward/messages",
  );
  await page.getByTestId("agent-send").click();
  expect((await request).postDataJSON()).toMatchObject({ model: "low" });
});
