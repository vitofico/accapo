import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

test("a private Auto edit keeps its undo target through a failed restore", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (location.protocol === "http:")
      localStorage.setItem("galley.agentAcceptanceMode.review-auto", "auto");
  });
  await gotoEditor(page, { id: "review-auto" });
  const id = (key: string) => page.getByTestId(key);
  await expect(id("status")).toContainText("page(s)", { timeout: 60000 });
  await openAgentPanel(page);
  await page.getByText("Context, budget and privacy", { exact: true }).click();
  await page.getByLabel(/Private conversation/).check();
  await id("agent-request").fill("Add a demo section. PromptOnlyRabbit");
  await id("agent-send").click();
  const undo = id("agent-auto-undo");
  await expect(undo).toBeVisible({ timeout: 60000 });
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "PromptOnlyRabbit",
  );
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name === "galley-versions-v1" && args[1] === "readwrite") {
        IDBDatabase.prototype.transaction = original;
        throw new DOMException("Test quota", "QuotaExceededError");
      }
      return original.apply(this, args);
    };
  });
  await undo.click();
  await expect(undo).toBeEnabled();
  await expect(id("agent-auto-applied")).not.toContainText("Reverted");
  await expect(id("editor")).toContainText(
    "Inserted by the Accapo demo agent.",
  );
  await undo.click();
  await expect(id("agent-auto-applied")).toContainText("Reverted");
  await expect(id("editor")).not.toContainText(
    "Inserted by the Accapo demo agent.",
  );
});

test("two chats keep separate proposals and composer text", async ({
  page,
}) => {
  await gotoEditor(page);
  const id = (key: string) => page.getByTestId(key);
  await expect(id("status")).toContainText("page(s)", { timeout: 60000 });
  await openAgentPanel(page);
  for (const name of ["Alpha", "Beta"]) {
    await id("agent-request").fill("Add a demo section for " + name);
    await id("agent-send").click();
    await expect(id("proposal-review-open")).toBeVisible({ timeout: 60000 });
    if (name === "Alpha") {
      await id("agent-session-new").click();
      await expect(id("agent-request")).toHaveValue("");
      await expect(id("proposal-review-open")).toHaveCount(0);
    }
  }
  await page.getByRole("button", { name: /Review in .*Alpha/ }).click();
  await expect(id("agent-transcript")).toContainText("Alpha");
  await expect(id("agent-transcript")).not.toContainText("Beta");
  await expect(id("proposal-review-open")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Review in .*Beta/ }),
  ).toBeVisible();
});

test("another chat's run is named, and each chat keeps its own text", async ({
  page,
}) => {
  await gotoEditor(page);
  const id = (key: string) => page.getByTestId(key);
  await expect(id("status")).toContainText("page(s)", { timeout: 60000 });
  await openAgentPanel(page);
  await id("agent-request").fill("Alpha section");
  await id("agent-send").click();
  await id("agent-request").fill("Alpha follow-up");
  await id("agent-session-new").click();
  await expect(id("agent-request")).toHaveValue("");
  await expect(id("agent-stop")).toHaveText("Stop that run");
  await id("agent-running-elsewhere").click();
  await expect(id("agent-transcript")).toContainText("Alpha section");
  await expect(id("agent-request")).toHaveValue("Alpha follow-up");

  // The draft blocks this chat. Its advice is a new chat, so the text goes along.
  await expect(id("proposal-review-open")).toBeVisible({ timeout: 60000 });
  await id("agent-send").click();
  await expect(id("agent-alert")).toContainText("start a new chat");
  await id("agent-session-new").click();
  await expect(id("agent-request")).toHaveValue("Alpha follow-up");
});

test("a refused refinement keeps its text", async ({ page }) => {
  await gotoEditor(page);
  const id = (key: string) => page.getByTestId(key);
  await expect(id("status")).toContainText("page(s)", { timeout: 60000 });
  await openAgentPanel(page);
  await id("agent-send").click();
  await expect(id("proposal-review-open")).toBeVisible({ timeout: 60000 });
  await page.getByText("Context, budget and privacy", { exact: true }).click();
  // No passage is selected, so there is nothing to refine within.
  await page.getByLabel("Document context").selectOption("selection");
  await id("proposal-review-open").click();
  await id("refine-proposal").click();
  await id("refine-input").fill("make it shorter");
  await id("refine-submit").click();
  await expect(id("agent-alert")).toContainText("could not be located");
  await expect(id("refine-input")).toHaveValue("make it shorter");
});

test("the token cap can be retyped and survives opening another file", async ({
  page,
}) => {
  await gotoEditor(page);
  await openAgentPanel(page);
  const settings = page.getByText("Context, budget and privacy", { exact: true });
  const cap = page.getByLabel("Hard next-turn token cap", { exact: true });
  await settings.click();
  await cap.fill("900");
  await cap.press("ControlOrMeta+a");
  await cap.press("Backspace");
  await expect(cap).toHaveValue("");
  await cap.pressSequentially("5000");
  await cap.blur();
  await expect(cap).toHaveValue("5000");
  await page.getByLabel(/Include recent conversation/).check();
  await openFilesDock(page);
  await page.getByTestId("new-file-path").fill("/other.typ");
  await page.getByTestId("add-file").click();
  await expect(page.getByTestId("agent-target")).toContainText("/other.typ");
  await expect(cap).toHaveCount(0);
  await settings.click();
  await expect(cap).toHaveValue("5000");
  await expect(page.getByLabel(/Include recent conversation/)).toBeChecked();
});

test("selected literal locks last for one task", async ({ page }) => {
  await gotoEditor(page, { id: "literal-review" });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("The value is $x^2$.");
  await expect(page.getByTestId("status")).toContainText("page(s)", { timeout: 60000 });
  await openAgentPanel(page);
  await page.getByText("Context, budget and privacy", { exact: true }).click();
  const protect = page.getByLabel(/Require manual review when quantities/);
  await protect.check();
  await page.getByText(/Protect all literals/).click();
  await page.getByLabel("$x^2$", { exact: true }).check();
  await expect(page.getByText(/Protect only selected literals/)).toContainText("(1)");
  await page.getByTestId("agent-send").click();
  await expect(page.getByTestId("proposal-review-open")).toBeVisible({ timeout: 60000 });
  await expect(protect).not.toBeChecked();
});

test("Auto Undo preserves intervening user edits", async ({ page }) => {
  await page.addInitScript(() => {
    if (location.protocol === "http:")
      localStorage.setItem("galley.agentAcceptanceMode.later-edit", "auto");
  });
  await gotoEditor(page, { id: "later-edit" });
  await expect(page.getByTestId("status")).toContainText("page(s)", { timeout: 60000 });
  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();
  const undo = page.getByTestId("agent-auto-undo");
  await expect(undo).toBeVisible({ timeout: 60000 });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" My next sentence.");
  await undo.click();
  await expect(page.getByTestId("agent-toast-error")).toContainText("Newer edits are present");
  await expect(editor).toContainText("My next sentence.");
  await expect(page.getByTestId("agent-auto-applied")).not.toContainText("Reverted");
});
