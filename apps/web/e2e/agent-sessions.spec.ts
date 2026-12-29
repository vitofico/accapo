import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

/**
 * Agent sessions (redesign/agent-mode) — the session bar lets authors maintain
 * multiple independent conversations with the agent and switch between them.
 * Each session keeps its own transcript; switching sessions swaps the visible
 * transcript without losing prior messages.
 *
 * These tests use the same Demo-model path as agent.spec.ts: the editor boots
 * with a pre-filled request, the Demo model runs offline (no network stub
 * needed), and Send produces a user turn in the transcript immediately.
 *
 * Session isolation is display-only (localStorage) and does not involve running
 * the agent through to a diff — we only need the user prompt to appear in the
 * transcript to verify isolation.
 */

test("session bar: sending a prompt records it in the transcript", async ({ page }) => {
  await gotoEditor(page);
  await openAgentPanel(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  // The session bar is visible and shows the default session.
  await expect(page.getByTestId("agent-session-bar")).toBeVisible();
  await expect(page.getByTestId("agent-session-title")).toBeVisible();

  // Transcript is empty before any send.
  const transcript = page.getByTestId("agent-transcript");
  await expect(transcript).toBeVisible();

  // Fill and send a prompt. The Demo agent pre-fills "Add a demo section…" — we
  // use a distinct string so we can assert it reliably.
  const request = page.getByTestId("agent-request");
  await request.fill("Session-1 unique prompt");
  await page.getByTestId("agent-send").click();

  // The user turn appears in the transcript immediately after Send.
  await expect(transcript.locator(".agent-turn-user")).toContainText("Session-1 unique prompt");

  // Stop any in-flight run so it doesn't affect later tests.
  const stop = page.getByTestId("agent-stop");
  if (await stop.isVisible()) {
    await stop.click();
    await expect(stop).toHaveCount(0, { timeout: 30_000 });
  }
});

test("session isolation: new session hides the first session's prompt", async ({ page }) => {
  await gotoEditor(page, { id: "e2e-sessions" });
  await openAgentPanel(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  const transcript = page.getByTestId("agent-transcript");

  // Send a prompt in session 1.
  const request = page.getByTestId("agent-request");
  await request.fill("Session-1 isolation prompt");
  await page.getByTestId("agent-send").click();
  await expect(transcript.locator(".agent-turn-user")).toContainText("Session-1 isolation prompt");

  // Stop the run so we're in a clean state.
  const stop = page.getByTestId("agent-stop");
  if (await stop.isVisible()) {
    await stop.click();
    await expect(stop).toHaveCount(0, { timeout: 30_000 });
  }

  // Create a new session via the session bar.
  await page.getByTestId("agent-session-new").click();

  // The new session's transcript is empty — session 1's prompt is NOT shown.
  await expect(transcript.locator(".agent-turn-user")).toHaveCount(0);

  // Send a different prompt in session 2.
  await request.fill("Session-2 isolation prompt");
  await page.getByTestId("agent-send").click();
  await expect(transcript.locator(".agent-turn-user")).toContainText("Session-2 isolation prompt");

  // Stop the run.
  if (await stop.isVisible()) {
    await stop.click();
    await expect(stop).toHaveCount(0, { timeout: 30_000 });
  }
});

test("session switcher: switching back to session 1 restores its transcript", async ({ page }) => {
  await gotoEditor(page, { id: "e2e-switcher" });
  await openAgentPanel(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  const transcript = page.getByTestId("agent-transcript");
  const request = page.getByTestId("agent-request");
  const stop = page.getByTestId("agent-stop");

  // Session 1: send a prompt.
  await request.fill("Switcher session-1 prompt");
  await page.getByTestId("agent-send").click();
  await expect(transcript.locator(".agent-turn-user")).toContainText("Switcher session-1 prompt");
  if (await stop.isVisible()) {
    await stop.click();
    await expect(stop).toHaveCount(0, { timeout: 30_000 });
  }

  // Create session 2.
  await page.getByTestId("agent-session-new").click();
  await expect(transcript.locator(".agent-turn-user")).toHaveCount(0);

  // Session 2: send a prompt.
  await request.fill("Switcher session-2 prompt");
  await page.getByTestId("agent-send").click();
  await expect(transcript.locator(".agent-turn-user")).toContainText("Switcher session-2 prompt");
  if (await stop.isVisible()) {
    await stop.click();
    await expect(stop).toHaveCount(0, { timeout: 30_000 });
  }

  // Open the session switcher and click session 1.
  await page.getByTestId("agent-session-title").click();
  await expect(page.getByTestId("agent-session-switcher")).toBeVisible();

  // Session rows have independent switch, rename and delete buttons.
  const sessions = page.getByRole("list", { name: "Sessions" });
  await expect(sessions).toBeVisible();
  expect(await sessions.getByRole("listitem").count()).toBeGreaterThanOrEqual(2);
  await expect(sessions.getByRole("button", {name:"Switcher session-2 prompt",exact:true})).toHaveAttribute("aria-current","true");
  await expect(sessions.getByRole("button", {name:"Rename Switcher session-1 prompt"})).toBeVisible();
  await expect(sessions.getByRole("button", {name:"Delete Switcher session-1 prompt"})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("agent-session-title")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sessions).toBeVisible();

  // Sessions are listed; pick the one that isn't the active one
  // (it has data-active="false" or is the item NOT labelled "Switcher session-2 prompt").
  const items = page.getByTestId("agent-session-item");
  const count = await items.count();
  expect(count).toBeGreaterThanOrEqual(2);

  // Find and click the session-1 item (the one whose title matches or isn't the active session).
  for (let i = 0; i < count; i++) {
    const item = items.nth(i);
    const isActive = (await item.getAttribute("data-active")) === "true";
    if (!isActive) {
      await item.click();
      break;
    }
  }
  await expect(page.getByTestId("agent-session-switcher")).toHaveCount(0);

  // Session 1's prompt is back; session 2's is not.
  await expect(transcript.locator(".agent-turn-user")).toContainText("Switcher session-1 prompt");
  await expect(transcript.locator(".agent-turn-user")).not.toContainText(
    "Switcher session-2 prompt",
  );
});

test("deleting a session always leaves at least one session in the bar", async ({ page }) => {
  await gotoEditor(page, { id: "e2e-delete" });
  await openAgentPanel(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  // Start from a clean state: there is at least 1 session.
  await expect(page.getByTestId("agent-session-bar")).toBeVisible();

  // Open the switcher to access delete.
  await page.getByTestId("agent-session-title").click();
  await expect(page.getByTestId("agent-session-switcher")).toBeVisible();

  // Delete the (only or active) session.
  const deleteBtn = page.getByTestId("agent-session-delete").first();
  await deleteBtn.click();

  // The session bar must still be present and the transcript must still be usable.
  await expect(page.getByTestId("agent-session-bar")).toBeVisible();
  await expect(page.getByTestId("agent-transcript")).toBeVisible();

  // Close the switcher if still open.
  const switcher = page.getByTestId("agent-session-switcher");
  if (await switcher.isVisible()) {
    await page.getByTestId("agent-session-title").click();
    await expect(switcher).toHaveCount(0);
  }

  // Can still send a new message in the surviving session.
  await page.getByTestId("agent-request").fill("Post-delete prompt");
  await expect(page.getByTestId("agent-send")).toBeEnabled();
});

/** Conversations as an earlier visit stored them, newest first. */
async function seedChats(
  page: import("@playwright/test").Page,
  id: string,
  chats: { title: string; answer: string }[],
) {
  await page.addInitScript(([key, list]) => {
    if (localStorage.getItem(key)) return;
    const hour = 3_600_000;
    const sessions = list.map(({ title, answer }, i) => {
      const at = Date.now() - (i + 1) * 2 * hour;
      return {
        id: `s-${i}`, title, createdAt: at, updatedAt: at,
        messages: [
          { id: `m-${i}-1`, role: "user", text: title, at },
          { id: `m-${i}-2`, role: "assistant", text: answer, status: "finished", at },
        ],
      };
    });
    localStorage.setItem(key, JSON.stringify({ sessions, activeId: "s-0" }));
  }, [`galley.agentSessions.${id}`, chats] as const);
  await gotoEditor(page, { id });
  await expect(page.locator('[data-testid="tab"][data-tab="agent"], [data-testid="rail-agent"]').filter({ visible: true })).toBeVisible();
  await openAgentPanel(page);
}
const long = (name: string) =>
  Array.from({ length: 80 }, (_, i) => `${name} line ${i + 1}`).join("\n");

test("a chat keeps its lines, names its speakers, scrolls by keyboard and opens at its end", async ({ page }) => {
  await seedChats(page, "e2e-read", [
    { title: "First", answer: long("First") },
    { title: "Second", answer: long("Second") },
  ]);
  const conversation = page.getByRole("region", { name: "Conversation" });
  await expect(conversation).toContainText("You: First");
  await expect(conversation).toContainText("Agent: Finished.");
  const answer = conversation.locator(".agent-turn-assistant .agent-turn-text");
  // 80 lines of at least 15px each: as one paragraph they would be far shorter.
  expect((await answer.boundingBox())!.height).toBeGreaterThan(80 * 15);

  const top = () => conversation.evaluate((el) => el.scrollTop);
  const fromEnd = () => conversation.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect.poll(fromEnd).toBeLessThan(2);
  await conversation.focus();
  await page.keyboard.press("Home");
  await expect.poll(top).toBe(0);
  await page.keyboard.press("PageDown");
  await expect.poll(top).toBeGreaterThan(0);
  await page.keyboard.press("Home");
  await expect.poll(top).toBe(0);

  await page.getByTestId("agent-session-title").click();
  await page.getByTestId("agent-session-item").nth(1).click();
  await expect(conversation).toContainText("Second line 80");
  await expect.poll(fromEnd).toBeLessThan(2);
});

test("the chat list tells chats apart, closes on an outside click and undoes a deletion", async ({ page }) => {
  await seedChats(page, "e2e-list", [
    { title: "Alpha", answer: "Alpha answer" },
    { title: "Beta", answer: "Beta answer" },
    { title: "Gamma", answer: "Gamma answer" },
  ]);
  const id = (key: string) => page.getByTestId(key);
  const items = id("agent-session-item");
  await page.getByText("Context, budget and privacy", { exact: true }).click();
  await page.getByLabel(/Private conversation/).check();
  await id("agent-session-title").click();
  await expect(items.nth(0)).toHaveAccessibleDescription("Private · 2 messages · 2 hours ago");
  await expect(items.nth(1)).toHaveAccessibleDescription("2 messages · 4 hours ago");
  await id("agent-session-rename").first().click();
  await id("agent-session-rename-input").fill("");
  await id("agent-session-rename-input").pressSequentially("x".repeat(65));
  await expect(id("agent-session-rename-input")).toHaveValue("x".repeat(60));
  await page.keyboard.press("Escape");
  await expect(id("agent-session-switcher")).toBeVisible();
  // A click elsewhere closes the list and keeps the name typed so far.
  await id("agent-session-rename").nth(2).click();
  await id("agent-session-rename-input").fill("Gamma renamed");
  await id("agent-request").click();
  await expect(id("agent-session-switcher")).toHaveCount(0);

  await id("agent-session-title").click();
  await expect(items.nth(2)).toHaveAccessibleName("Gamma renamed");
  await page.getByRole("button", { name: "Delete Beta", exact: true }).click();
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toBeFocused();
  await expect(items.nth(1)).toHaveAccessibleName("Gamma renamed");
  await id("agent-undo-delete").click();
  await expect(id("agent-undo-delete")).toHaveCount(0);
  await id("agent-session-title").click();
  await page.getByRole("button", { name: "Beta", exact: true }).click();
  await expect(id("agent-transcript")).toContainText("Beta answer");

  // Cleared text must not come back through Undo.
  await id("agent-session-title").click();
  await page.getByRole("button", { name: "Delete Gamma renamed", exact: true }).click();
  await expect(id("agent-undo-delete")).toBeVisible();
  await page.getByRole("button", { name: "Clear project conversation text" }).click();
  await expect(id("agent-undo-delete")).toHaveCount(0);
  await id("agent-session-title").click();
  await expect(items).toHaveCount(1);
  await page.keyboard.press("Escape");

  // The remaining chat is empty, so a new one is that chat, ready to write in.
  await id("agent-session-new").click();
  await expect(id("agent-request")).toBeFocused();
  await id("agent-session-title").click();
  await expect(items).toHaveCount(1);
});

test("a second tab of the project keeps the chats of both", async ({ page, context }) => {
  await seedChats(page, "e2e-two-tabs", [
    { title: "Alpha", answer: "Alpha answer" },
    { title: "Beta", answer: "Beta answer" },
    { title: "Gamma", answer: "Gamma answer" },
  ]);
  const other = await context.newPage();
  await gotoEditor(other, { id: "e2e-two-tabs" });
  await openAgentPanel(other);
  const items = (tab: typeof page) => tab.getByTestId("agent-session-item");

  await page.getByTestId("agent-session-title").click();
  await page.getByRole("button", { name: "Delete Gamma", exact: true }).click();
  await expect(items(page)).toHaveCount(2);

  // The other tab writes its own change; it must not bring Gamma back.
  await other.getByTestId("agent-session-title").click();
  await expect(items(other)).toHaveCount(2);
  await other.getByTestId("agent-session-rename").nth(1).click();
  await other.getByTestId("agent-session-rename-input").fill("Beta renamed");
  await other.keyboard.press("Enter");
  await expect(items(page).nth(1)).toHaveAccessibleName("Beta renamed");
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("galley.agentSessions.e2e-two-tabs")!).sessions.map(
      (chat: { title: string }) => chat.title,
    ),
  );
  expect(stored.sort()).toEqual(["Alpha", "Beta renamed"]);
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the chat controls are finger-sized", async ({ page }) => {
    await seedChats(page, "e2e-touch", [
      { title: "Alpha", answer: "Alpha answer" },
      { title: "Beta", answer: "Beta answer" },
    ]);
    const size = async (key: string) => {
      const box = (await page.getByTestId(key).first().boundingBox())!;
      return Math.round(Math.min(box.width, box.height));
    };
    expect(await size("agent-session-new")).toBeGreaterThanOrEqual(44);
    expect(await size("agent-overflow-button")).toBeGreaterThanOrEqual(44);
    await page.getByTestId("agent-session-title").tap();
    expect(await size("agent-session-rename")).toBeGreaterThanOrEqual(44);
    expect(await size("agent-session-delete")).toBeGreaterThanOrEqual(44);
    await page.getByRole("button", { name: "Delete Beta", exact: true }).tap();
    expect(await size("agent-undo-delete")).toBeGreaterThanOrEqual(44);
    const dismiss = (await page.getByTestId("agent-toast-notice").getByRole("button", { name: "Dismiss" }).boundingBox())!;
    expect(Math.round(Math.min(dismiss.width, dismiss.height))).toBeGreaterThanOrEqual(44);
  });
});

test("opening another file warns about the running agent and records why it stopped", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("galley.provider", JSON.stringify({
      kind: "openai-compatible", label: "Fixture", baseUrl: location.origin + "/slow-agent/v1",
      model: "slow-text", isLocal: false, transport: { mode: "direct", apiKey: "fixture" },
    })));
  await page.route("**/slow-agent/v1/chat/completions", () => {}); // never answers
  await gotoEditor(page, { id: "e2e-switch-file" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await openFilesDock(page);
  await page.getByTestId("new-file-path").fill("/notes.typ");
  await page.getByTestId("add-file").click();
  await expect(page.getByTestId("agent-target")).toContainText("/notes.typ");
  await openAgentPanel(page);
  await page.getByTestId("agent-request").fill("Tighten the notes");
  await page.getByTestId("agent-send").click();
  await expect(page.getByTestId("agent-stop")).toBeVisible();

  await openFilesDock(page);
  await page.getByTestId("project-file").filter({ hasText: "main.typ" }).click();
  await expect(page.getByTestId("accept-notice")).toContainText("stops the agent's current run");
  await expect(page.getByTestId("agent-stop")).toBeVisible();
  await page.getByTestId("switch-file-anyway").click();
  await expect(page.getByTestId("agent-target")).toContainText("/main.typ");
  await openAgentPanel(page);
  const transcript = page.getByTestId("agent-transcript");
  await expect(transcript).toContainText("Tighten the notes");
  await expect(transcript).toContainText("Stopped when you left this file.");
});
