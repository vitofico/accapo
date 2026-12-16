import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";

test("provider draft can be checked, filtered, reset and discarded locally", async ({
  page,
}) => {
  await page.route("https://models.example/v1/models", (route) =>
    route.fulfill({ json: { data: [{ id: "small" }, { id: "large" }] } }),
  );
  await page.goto("/settings");
  const field = (name: string) => page.getByTestId("provider-" + name);
  await field("baseurl").fill("https://models.example/v1");
  await field("apikey").fill("test-key");
  await expect(page.getByText(/The destination changed/)).toBeVisible();
  await page.getByRole("button", { name: "Clear draft key" }).click();
  await expect(field("apikey")).toHaveValue("");
  await field("load-models").click();
  await page.getByLabel("Filter available models").fill("LAR");
  await expect(page.getByText("1 of 2 models")).toBeVisible();
  await page.getByRole("combobox", { name: "Text model", exact: true }).selectOption("large");
  await expect(field("text-model")).toHaveValue("large");
  await page.getByLabel("Stream idle timeout").fill("999");
  await expect(field("save")).toBeDisabled();
  await expect(field("test")).toBeDisabled();
  await page.getByRole("button", { name: "Reset timeouts" }).click();
  await expect(field("save")).toBeEnabled();
  await page.getByRole("button", { name: "Discard connection edits" }).click();
  await expect(field("baseurl")).toHaveValue("https://api.openai.com/v1");
  await expect(field("text-model")).toHaveCount(0);
});

test("composer shortcuts navigate without sending and cost plans compare locally", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "openai-compatible",
        label: "Test",
        model: "test",
        baseUrl: "https://models.example/v1",
        isLocal: false,
        transport: { mode: "direct" },
      }),
    ),
  );
  await page.route("https://models.example/**", (route) => route.abort());
  await gotoEditor(page);
  await openAgentPanel(page);
  const request = page.getByTestId("agent-request");
  await request.fill("/");
  const options = page
    .getByTestId("agent-slash-suggestions")
    .getByRole("option");
  await request.press("PageDown");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await request.press("PageUp");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await request.press("Escape");
  await expect(request).toHaveValue("/");
  await page.locator(".composer-tools").getByText("Expand").click();
  await expect(request).toHaveAttribute("rows", "7");
  await page.getByText("Context, budget and privacy", { exact: true }).click();
  await page.getByText("Model checks and cost", { exact: false }).click();
  await page.getByText("Estimate cost with my rates").click();
  await page.getByText("Use today’s date").click();
  await page.getByLabel("Input rate").fill("-1");
  await expect(page.getByText("Rates must be zero or higher.")).toBeVisible();
  await page.getByLabel("Input rate").fill("1");
  await page.getByLabel("Output rate").fill("2");
  await expect(page.getByText(/Upper estimate ·/)).toContainText(
    "$0.002000 output",
  );
  await page.getByText("Keep plan for comparison").click();
  await page.getByLabel("Planned output tokens").fill("2000");
  await expect(page.getByText(/Upper estimate vs kept plan/)).toContainText(
    "$0.002000 more",
  );
});
