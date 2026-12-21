import { expect, test } from "@playwright/test";
import { skipDemoSeed, suppressCoachOverlay } from "./app-helpers.js";

test("reviews an outline before creation and edits the excerpt before filing", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.addInitScript(() =>
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "openai-compatible",
        label: "Fixture",
        baseUrl: location.origin + "/library-test/v1",
        model: "library-text",
        isLocal: false,
        transport: { mode: "direct", apiKey: "fixture" },
      }),
    ),
  );
  const calls: string[] = [];
  await page.route("**/library-test/v1/chat/completions", (route) => {
    calls.push(route.request().postData()!);
    const content = JSON.stringify(
      calls.length === 1
        ? {
            title: "Light",
            sections: [
              {
                heading: "Motion",
                text: "A photon travels in a straight line.",
              },
            ],
          }
        : {
            summary: "An excerpt about light.",
            tags: ["Physics", "Lecture"],
            collection: "Science",
          },
    );
    return route.fulfill({
      json: {
        id: "test",
        model: "library-text",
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
  await page.goto("/library");
  await page.getByRole("button", { name: "More creation options" }).click();
  await page
    .getByText(/^Describe a project/)
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Describe a project" });
  await dialog
    .getByLabel("Project brief")
    .fill("Outline for a physics lesson.");
  await expect(dialog.getByTestId("agent-destination")).toContainText(
    new URL(page.url()).host,
  );
  expect(calls).toHaveLength(0);
  await dialog.getByRole("button", { name: "Generate outline" }).click();
  await expect(dialog).toContainText("A photon travels");
  await expect(page.getByTestId("project-card")).toHaveCount(0);
  expect(calls).toHaveLength(1);
  await dialog.getByLabel("Project name").fill("Light and motion");
  await dialog.getByRole("button", { name: "Accept and create" }).click();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await page.reload();
  await expect(page.getByTestId("project-name")).toHaveText("Light and motion");
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("A photon travels");
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.getByTestId("open-library").click();

  const card = page
    .getByTestId("project-card")
    .filter({ hasText: "Light and motion" })
    .first();
  await card.getByTestId("project-menu").click();
  await page
    .getByText(/^Summarize & organize/)
    .first()
    .click();
  const review = page.getByRole("dialog", { name: "Summarize & organize" });
  await expect(review.getByLabel("Text to send")).toHaveValue(
    /A photon travels/,
  );
  await review.getByLabel("Text to send").fill("Only light");
  expect(calls).toHaveLength(1);
  await review.getByRole("button", { name: "Suggest organization" }).click();
  await expect(review).toContainText("An excerpt about light.");
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain("Only light");
  expect(calls[1]).not.toContain("A photon travels");
  await expect(card.getByTestId("project-tag")).toHaveCount(0);
  await review.getByRole("checkbox", { name: "Lecture" }).uncheck();
  await expect(review.getByLabel("Collection")).toHaveValue("Science");
  // Fail just the first collection write, after the tags have been accepted.
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("galley.desk.v1.") && value.includes("Science")) {
        Storage.prototype.setItem = original;
        throw new DOMException("Storage full", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  });
  const apply = review.getByRole("button", { name: "Apply suggestions" });
  await apply.click();
  await expect(review.getByRole("alert")).toBeVisible();
  await expect(review.getByRole("status")).toContainText("Physics");
  await expect(review.getByLabel("Collection")).toHaveValue("Science");
  await apply.click();
  await expect(review).toBeHidden();
  await expect(card.getByTestId("project-tag")).toHaveText(["Physics"]);
  expect(calls).toHaveLength(2);
});
