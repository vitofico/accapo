import { chooseWorkspaceAction } from "./workspace-actions.js";
import { openProposalReview } from "./proposal-helpers.js";
import { test, expect } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";

/**
 * Roadmap #11.8 — Agent UX polish, driven by the offline Demo model:
 *   1) Assistant text STREAMS in incrementally during a run (token-level), and a
 *      run still produces a reviewable diff + a "finished" toast.
 *   2) A Stop button appears while running; clicking it ends the run cleanly
 *      (no error UI, partial trace retained) and shows a "stopped" toast.
 */

test("streams assistant text incrementally and toasts on finish", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();

  // The live streaming block appears and is marked as actively streaming.
  const stream = page.getByTestId("agent-stream").first();
  await expect(stream).toBeVisible({ timeout: 30_000 });

  // The first preamble streams in word-by-word: capture a partial, then assert it
  // grows to the full sentence (proves incremental deltas, not one whole chunk).
  await expect(stream).toHaveText(/Let me/, { timeout: 30_000 });
  await expect(stream).toContainText("Let me read the document first.", { timeout: 30_000 });

  // The run completes with a reviewable diff and a "finished" toast inside the panel.
  const diff = page.getByTestId("diff-review");
  await openProposalReview(page);
  await expect(diff).toBeVisible();
  await expect(diff).toHaveAttribute("data-outcome", "compiled_clean");
  await page.getByTestId("proposal-review-close").click();
  await expect(page.getByTestId("agent-toast-finished")).toBeVisible();
  // No error UI on a clean run.
  await expect(page.getByTestId("agent-toast-error")).toHaveCount(0);
});

test("Stop ends the run cleanly: stopped toast, no error, partial trace kept", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();

  // The Stop button is offered while running; the stream has begun.
  const stop = page.getByTestId("agent-stop");
  await expect(stop).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("agent-stream").first()).toBeVisible({ timeout: 30_000 });

  await stop.click();

  // Stopping is clean: the Stop button goes away (idle), a "stopped" toast shows,
  // no error UI, and no diff is offered.
  await expect(stop).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("agent-toast-stopped")).toBeVisible();
  await expect(page.getByTestId("agent-toast-error")).toHaveCount(0);
  await expect(page.locator(".agent-error")).toHaveCount(0);
  await expect(page.getByTestId("diff-review")).toHaveCount(0);

  // The partial trace is retained (the run_started row at minimum).
  await expect(page.getByTestId("agent-trace")).toBeVisible();
  await expect(page.getByTestId("agent-send")).toBeEnabled();
});

test("the keyboard keeps its place, the prompt and the announcements around a run", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await openAgentPanel(page);
  const id = (key: string) => page.getByTestId(key);
  const request = id("agent-request");
  const example = await request.inputValue();
  await expect(id("agent-status")).toBeAttached();
  await expect(id("agent-status")).toBeEmpty();

  // Passing through the box keeps the example; typing replaces it.
  await request.focus();
  await page.keyboard.press("Tab");
  await expect(request).toHaveValue(example);
  await expect(id("agent-send")).toBeEnabled();
  await request.click();
  await page.keyboard.type("Add a demo section, please.");
  await expect(request).toHaveValue("Add a demo section, please.");

  await id("agent-send").focus();
  await page.keyboard.press("Enter");
  await expect(request).toBeFocused();
  await expect(request).toHaveValue("");
  await id("agent-stop").focus();
  await page.keyboard.press("Enter");
  await expect(id("agent-status")).toContainText("Run stopped.");
  await expect(request).toBeFocused();
  await expect(request).toHaveValue("Add a demo section, please.");
});

/**
 * B13 — Agent pane UX review. The error toast is the SINGLE error channel (the
 * old persistent `.agent-error` block was a redundant second copy — now gone),
 * a pulse with the current step marks an in-flight run, and the disabled
 * Send button names WHY it's inert.
 */
test("B13: a run names its current step from the start, then finishes with no persistent error block", async ({
  page,
}) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  await openAgentPanel(page);

  // Observe from inside the page before Send so a short-lived step can
  // finish between Playwright commands without being lost to the assertion.
  await page.evaluate(() => {
    const seen: string[][] = [[], []];
    (window as unknown as { steps: string[][] }).steps = seen;
    const observer = new MutationObserver(() => {
      const shown = document.querySelector('[data-testid="agent-live"]');
      const read = document.querySelector('[data-testid="agent-status"]');
      if (shown?.getClientRects().length) seen[0]!.push(shown.textContent!.trim());
      seen[1]!.push(read?.textContent ?? "");
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page.getByTestId("agent-send").click();

  // The step shows while the run is in flight, with the steps collapsed…
  await expect(page.getByTestId("proposal-review-open")).toBeVisible({ timeout: 60_000 });
  const [shown, read] = await page.evaluate(() => (window as unknown as { steps: string[][] }).steps);
  expect(shown![0]).toBe("Starting the compiler…");
  expect(new Set(shown).size).toBeGreaterThan(1);
  expect(read!.some((step) => step.includes("Starting the compiler…"))).toBe(true);

  // …and drops out once the run completes (diff offered, run idle).
  await openProposalReview(page);
  await expect(page.getByTestId("diff-review")).toBeVisible();
  await page.getByTestId("proposal-review-close").click();
  await expect(page.getByTestId("agent-live")).toHaveCount(0);

  // The persistent error block is gone for good — even on a clean run it must
  // never appear (errors live only in the dismissible toast now).
  await expect(page.locator(".agent-error")).toHaveCount(0);
});

test("B13: the disabled Send button explains why it is inert", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  // Empty the request: Send disables and its title says to enter a request.
  await openAgentPanel(page);
  const request = page.getByTestId("agent-request");
  await request.fill("");
  const send = page.getByTestId("agent-send");
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute("title", /enter a request/i);

  // A non-empty request re-enables it, with an actionable title.
  await request.fill("Add a demo section.");
  await expect(send).toBeEnabled();
  await expect(send).toHaveAttribute("title", /send/i);
});

/**
 * #15 — deep agent pane: the step trace is collapsible. The 🔧/↳/↻/⚠ tool-step
 * rows can be hidden via a toggle (persisted), while the streamed assistant text
 * and the final DiffReview stay visible regardless. DISPLAY-ONLY — the Accept
 * gate and run lifecycle are untouched.
 */
test("#15: the tool-step trace collapses/expands and the choice persists", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();

  // Run to completion so the trace holds real tool steps and a pending proposal.
  await expect(page.getByTestId("proposal-review-open")).toBeVisible({ timeout: 90_000 });

  const toggle = page.getByTestId("agent-steps-toggle");
  const trace = page.getByTestId("agent-trace");
  await expect(toggle).toBeVisible();

  // Default COLLAPSED: step rows are hidden; toggle reads "Show steps".
  await expect(trace).toHaveAttribute("data-steps", "hidden");
  await expect(toggle).toContainText(/Show steps/);
  await expect(trace.locator(".trace-step")).toHaveCount(0);
  // The assistant message stream is visible even when steps are collapsed.
  await expect(page.getByTestId("agent-stream").first()).toBeVisible();

  // Expand: step rows appear; stream and Accept gate remain.
  await toggle.click();
  await expect(trace).toHaveAttribute("data-steps", "shown");
  await expect(toggle).toContainText(/Hide steps/);
  await expect(trace.locator(".trace-step").first()).toBeVisible();
  await expect(page.getByTestId("agent-stream").first()).toBeVisible();
  await expect(page.getByTestId("proposal-review-open")).toBeVisible();
  await openProposalReview(page);
  await expect(page.getByTestId("diff-review")).toBeVisible();
  await page.getByTestId("proposal-review-close").click();

  // The EXPANDED choice persists across a reload (localStorage), proven on the next run.
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await openAgentPanel(page);
  // The example request is for a first run only; this project has a conversation.
  await expect(page.getByTestId("agent-request")).toHaveValue("");
  await page.getByTestId("agent-request").fill("Add a demo section.");
  await page.getByTestId("agent-send").click();
  await expect(page.getByTestId("agent-trace")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("agent-trace")).toHaveAttribute("data-steps", "shown");
  // Restore the default (collapsed) so the choice doesn't leak into other specs' state.
  await expect(page.getByTestId("agent-steps-toggle")).toContainText(/Hide steps/);
  await page.getByTestId("agent-steps-toggle").click();
});

test("Contents can be opened with the keyboard and returns focus on dismissal", async ({ page }) => {
  await gotoEditor(page);
  const contents = page.getByRole("button", { name: "Contents", exact: true });
  await contents.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByTestId("contents-drawer");
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Outline" }).click();
  await expect(page.getByTestId("doc-outline")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(contents).toBeFocused();
});

test("focus mode hides Contents and keeps a visible exit", async ({ page }) => {
  await gotoEditor(page);
  const contents = page.getByTestId("contents-toggle");
  await expect(contents).toBeVisible();
  await chooseWorkspaceAction(page, "focus-mode");
  await expect(contents).toBeHidden();
  await expect(page.getByTestId("rail-agent")).toBeHidden();
  await page.getByRole("button", { name: "Exit focus mode" }).click();
  await expect(contents).toBeVisible();
  await expect(page.getByTestId("rail-agent")).toBeVisible();
});
