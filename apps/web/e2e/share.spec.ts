import { test, expect, type Page } from "@playwright/test";
import { gotoEditor, skipDemoSeed, suppressCoachOverlay } from "./app-helpers.js";
import { chooseWorkspaceAction } from "./workspace-actions.js";
import { openFilesDock } from "./files-dock.js";

const managedWeb = "http://localhost:4179";

async function signIn(page: Page) {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto(managedWeb);
  await page.getByTestId("auth-signin-button").click();
  await expect(page.getByTestId("library-controls")).toBeVisible();
}

/**
 * #14-C acceptance e2e — the last #14 exit criterion (#4): a user opens a
 * collaborative session from the project UI WITHOUT hand-editing the URL.
 *
 * Browser A boots the DEFAULT route (a local-first persistent project, NOT
 * connected), clicks "Share", and gets a join link. Browser B opens that link and
 * lands in the same room: both see presence ("2 editor(s)"), an edit in A appears
 * in B through the real `apps/sync` relay, and cross-peer attribution paints two
 * distinct authors. Collaboration is an explicit action — A starts non-connected.
 */
test("Share opens a live collaborative session from the UI (no hand-edited URL)", async ({
  browser,
}) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  try {
    const a = await ctxA.newPage();

    // A boots the default route → a persistent local project. NOT collaborative yet.
    await gotoEditor(a);
    await expect(a.getByTestId("open-library")).toBeVisible();
    await expect(a.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
    await expect(a.getByTestId("share-button")).toHaveText("Share");
    await expect(a.getByTestId("presence")).toHaveCount(0);
    await expect(a.getByTestId("collab-indicator")).toHaveCount(0);

    // Opening and dismissing the share controls leaves the project local.
    const openedSockets: string[] = [];
    a.on("websocket", (socket) => openedSockets.push(socket.url()));
    await a.getByTestId("share-button").click();
    await expect(a.getByTestId("start-share")).toBeVisible();
    await expect(a.getByTestId("share-disclosure")).toContainText(/recoverable deleted files/);
    await expect(a.getByTestId("share-disclosure")).toContainText(/localhost:\d+/);
    await expect(a.getByTestId("share-permission-note")).toContainText("can edit");
    await expect(a.getByTestId("share-role-viewer")).toHaveCount(0);
    await expect(a.getByTestId("collab-indicator")).toHaveCount(0);
    await expect(a.getByTestId("share-link")).toHaveCount(0);
    await a.keyboard.press("Escape");
    expect(openedSockets).toEqual([]);
    await a.getByTestId("share-button").click();
    await a.getByTestId("start-share").click();
    const linkInput = a.getByTestId("share-link");
    await expect(linkInput).toBeVisible({ timeout: 30_000 });
    const shareUrl = await linkInput.inputValue();
    expect(new URL(shareUrl).pathname).toMatch(/^\/join\/share-/);
    // A is now collaborative.
    await expect(a.getByTestId("collab-indicator")).toBeVisible();
    await expect(a.getByTestId("share-button")).toHaveText("Shared");
    await expect(a.getByTestId("share-button")).toHaveAccessibleName("Shared, open live collaboration");
    await expect(a.getByTestId("share-bar")).toContainText("Anyone holding this link can join:");

    // BUG-2 regression guard: the OWNER stays a full editor the INSTANT Share
    // connects — no read-only flash, no reload needed. Before the fix, merely
    // having a connection made the session role fall back to the fail-closed
    // `?role=` parse (the owner's `/p/<id>` URL has none) → the host wrongly
    // rendered read-only ("joined as a viewer") until a refresh dropped the
    // connection. The connection (established as `editor`) is now the source of
    // truth, so the agent pane shows NO viewer note and the editor still accepts
    // input for the host.
    await expect(a.getByTestId("agent-readonly-hint")).toHaveCount(0);
    await expect(a.getByTestId("share-peers")).not.toContainText("Viewer", {
      timeout: 30_000,
    });

    // B opens the very link A produced → is asked ONCE for a display name
    // (#19.4 spec §7; skippable), then joins the same room under that name.
    const b = await ctxB.newPage();
    await b.goto(shareUrl);
    await expect(b.getByTestId("join-name-prompt")).toBeVisible({ timeout: 30_000 });
    await b.getByTestId("join-name-input").fill("Bobbie");
    await b.getByTestId("join-name-submit").click();
    await expect(b.getByTestId("open-library")).toBeVisible();

    // The joiner's "Syncing…" cue (#14-C) is non-blocking and must CLEAR once the
    // room's state has landed — never get stuck. (It may flash too briefly to catch
    // reliably; asserting it ends gone is the deterministic, no-stuck contract.)
    await expect(b.getByTestId("join-syncing")).toHaveCount(0, { timeout: 30_000 });

    // Both peers see each other through the live sync server. #19.3: presence
    // lives in the Share popover — A's is already open from the click above;
    // B (a joiner) opens their own ("Shared" trigger) to see who's in the room.
    await b.getByTestId("share-button").click();
    await expect(a.getByTestId("presence")).toHaveText(/2 editor/, { timeout: 30_000 });
    await expect(b.getByTestId("presence")).toHaveText(/2 editor/, { timeout: 30_000 });

    // C2 old-path pin: a HEALTHY live link shows NO "Reconnecting…" banner — the
    // cue is purely additive to the drop/recover case (first connect stays silent).
    await expect(a.getByTestId("link-status-banner")).toHaveCount(0);
    await expect(b.getByTestId("link-status-banner")).toHaveCount(0);

    // #19.4 spec §7: the room roster lists peers BY NAME — B's chosen display
    // name shows on BOTH sides (it travels with B's presence/author identity),
    // and A (who never set a name) stays the anonymous "Editor".
    await expect(a.getByTestId("share-peers")).toContainText("Bobbie", { timeout: 30_000 });
    await expect(b.getByTestId("share-peers")).toContainText("Bobbie");
    await expect(a.getByTestId("share-peers")).toContainText("Editor");

    // L7: each side marks its OWN row "(you)" so the local client is
    // distinguishable from peers (two identical "Editor" rows would otherwise be
    // ambiguous). Exactly one row per roster is local; on B's side it is Bobbie.
    await expect(a.getByTestId("share-peer-you")).toHaveCount(1);
    await expect(b.getByTestId("share-peer-you")).toHaveCount(1);
    await expect(
      b.locator('.share-peer:has([data-testid="share-peer-you"])'),
    ).toContainText("Bobbie");

    // An edit in A's active file propagates to B's editor (CRDT over the relay).
    // Type at the document END and scroll B there: the demo main.typ (#20.2) is
    // taller than the editor viewport and CodeMirror renders only visible lines,
    // so the assert must look where the edit actually landed.
    const marker = `SHARED_FROM_A_${Date.now()}`;
    const editorA = a.locator('[data-testid="editor"] .cm-content');
    await editorA.click();
    await a.keyboard.press("ControlOrMeta+End");
    await a.keyboard.type(marker);
    const editorB = b.locator('[data-testid="editor"] .cm-content');
    await editorB.click();
    await b.keyboard.press("ControlOrMeta+End");
    await expect(editorB).toContainText(marker, { timeout: 30_000 });

    // B contributes its own text so two distinct authors exist in the doc.
    const markerB = `SHARED_FROM_B_${Date.now()}`;
    await editorB.click();
    await b.keyboard.press("ControlOrMeta+End");
    await b.keyboard.type(markerB);
    await editorA.click();
    await a.keyboard.press("ControlOrMeta+End");
    await expect(editorA).toContainText(markerB, { timeout: 30_000 });

    await expect(b.locator(".cm-attribution")).toHaveCount(0);
    await chooseWorkspaceAction(b, "show-authorship");
    // Cross-peer attribution renders in the project editor: B paints ≥2 distinct
    // author ids (A's spans + B's spans, each carrying its originating clientID).
    await expect(b.locator(".cm-attribution").first()).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(
        async () =>
          new Set(
            await b
              .locator(".cm-attribution")
              .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.authorId)),
          ).size,
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(2);

    // B18 — unshare: A (the owning host) stops sharing. The popover's Stop-sharing
    // button closes the live connection and reverts A to LOCAL-only editing.
    // M6: the action is now confirm-guarded — accept the dialog to proceed.
    await a.getByTestId("share-button").click();
    await expect(a.getByTestId("unshare-button")).toHaveText("Leave live session");
    a.once("dialog", (d) => void d.accept());
    await a.getByTestId("unshare-button").click();
    // The trigger reverts to "Share" and the collab chip disappears: A is local again.
    await expect(a.getByTestId("share-button")).toHaveText("Share", { timeout: 30_000 });
    await expect(a.getByTestId("collab-indicator")).toHaveCount(0);

    // A's further edits no longer reach B (they have drifted apart). Type a fresh
    // marker in A and assert it NEVER lands in B within a bounded window.
    const drift = `DRIFT_AFTER_UNSHARE_${Date.now()}`;
    await editorA.click();
    await a.keyboard.press("ControlOrMeta+End");
    await a.keyboard.type(drift);
    await expect(editorA).toContainText(drift, { timeout: 30_000 });
    await b.waitForTimeout(2_000);
    await expect(editorB).not.toContainText(drift);

    // A new session gets a fresh local capability.
    await a.getByTestId("share-button").click();
    await a.getByTestId("start-share").click();
    const linkInput2 = a.getByTestId("share-link");
    await expect(linkInput2).toBeVisible({ timeout: 30_000 });
    const shareUrl2 = await linkInput2.inputValue();
    expect(new URL(shareUrl2).pathname).toMatch(/^\/join\/share-/);
    expect(shareUrl2).not.toEqual(shareUrl);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

/**
 * B19-sharing-roles — a viewer link is read-only, an editor link is full-access.
 *
 * The real authenticated relay serves distinct credentials for the same project.
 */
test("Hosted Share opens distinct viewer and editor links, survives reload, and confirms revocation", async ({ browser }) => {
  const ctxA = await browser.newContext({ baseURL: managedWeb });
  const ctxV = await browser.newContext({ baseURL: managedWeb });
  const ctxE = await browser.newContext({ baseURL: managedWeb });
  try {
    const a = await ctxA.newPage();
    await signIn(a);
    await a.getByTestId("library-new-project").click();
    await expect(a.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

    await a.getByTestId("share-button").click();
    await expect(a.getByTestId("share-role-viewer")).toBeChecked();
    await a.getByTestId("start-share").click();
    await expect(a.getByTestId("share-link")).toBeVisible({ timeout: 30_000 });
    const viewerUrl = await a.getByTestId("share-link").inputValue();
    expect(new URL(viewerUrl).pathname).toMatch(/^\/join\/view-/);

    // Joining needs an account here, so the popover never says "anyone".
    await expect(a.getByTestId("share-popover")).toContainText("Anyone signed in with this link can");
    await expect(a.getByTestId("share-bar")).toContainText("Signed-in people with this link can join:");
    await expect(a.getByTestId("share-popover")).not.toContainText(/Anyone with this link|Anyone holding/);

    await a.getByTestId("share-role-editor").check();
    const editorUrl = await a.getByTestId("share-link").inputValue();
    expect(new URL(editorUrl).pathname).toMatch(/^\/join\/share-/);

    // A VIEWER joins the viewer link: it sees the project but has NO file-ops.
    const v = await ctxV.newPage();
    await signIn(v);
    await v.goto(viewerUrl);
    // A fresh context always gets the one-time name prompt (JoinRoot decides this
    // synchronously from the empty local profile). AWAIT it rather than snapshot
    // `isVisible()` — the snapshot races React's post-load mount, and a miss
    // would leave the modal up so `open-library` never renders (flaky timeout).
    await expect(v.getByTestId("join-name-prompt")).toBeVisible({ timeout: 30_000 });
    await v.getByTestId("join-name-submit").click();
    await expect(v.getByTestId("open-library")).toBeVisible({ timeout: 30_000 });
    await openFilesDock(v);
    // Wait for the shared content to arrive so the file tree is populated.
    await expect(v.getByTestId("project-file").first()).toBeVisible({ timeout: 30_000 });
    // Read-only enforcement: the new-file form and per-file ops are gone.
    await expect(v.getByTestId("new-file-path")).toHaveCount(0);
    await expect(v.getByTestId("add-file")).toHaveCount(0);
    await expect(v.getByTestId("delete-file")).toHaveCount(0);

    // SEC (B19): the ungated programmatic write paths are now CLOSED for a viewer
    // — the affordances are gone AND the handlers fail closed. The agent panel
    // (which carries the Accept that lands an agent edit) is replaced by a
    // read-only note. Assert on COUNT (not visibility) so a collapsed sidebar
    // doesn't make this flaky: the hint is mounted, the agent panel is not.
    await v.getByTestId("rail-agent").click();
    await expect(v.getByTestId("agent-readonly-hint")).toHaveCount(1, { timeout: 30_000 });
    await expect(v.getByTestId("agent-panel")).toHaveCount(0);
    // The editor refuses typed input (already read-only).
    const vMarker = `VIEWER_TYPED_${Date.now()}`;
    const vEditor = v.locator('[data-testid="editor"] .cm-content');
    await vEditor.click();
    await v.keyboard.type(vMarker);
    await expect(vEditor).not.toContainText(vMarker);

    // The ⌘K palette hides every MUTATING command for a viewer: applying a
    // template, importing, adding a citation, project instructions, and inserting
    // a reference are all absent (the registry won't list/run them).
    await v.keyboard.press("ControlOrMeta+k");
    await expect(v.getByTestId("command-palette")).toBeVisible({ timeout: 30_000 });
    const palette = v.getByTestId("command-palette");
    await expect(palette).not.toContainText("New from template");
    await expect(palette).not.toContainText("Add a citation");
    await expect(palette).not.toContainText("Import Markdown or LaTeX");
    await expect(palette).not.toContainText("Create diagram");
    await expect(palette).not.toContainText("Insert table");
    await expect(v.getByTestId("browse-insert")).toHaveCount(0);
    await expect(palette).not.toContainText("Project instructions");
    // A read-only action (toggling the theme) is STILL available — viewers can
    // still navigate and read.
    await expect(palette).toContainText("Toggle dark mode");
    await v.keyboard.press("Escape");

    // An EDITOR joins the editor link: full file-ops are present.
    const e = await ctxE.newPage();
    await signIn(e);
    await e.goto(editorUrl);
    // Same fresh-context name prompt — await it (see the viewer note above).
    await expect(e.getByTestId("join-name-prompt")).toBeVisible({ timeout: 30_000 });
    await e.getByTestId("join-name-submit").click();
    await expect(e.getByTestId("open-library")).toBeVisible({ timeout: 30_000 });
    await openFilesDock(e);
    await expect(e.getByTestId("new-file-path")).toBeVisible({ timeout: 30_000 });
    await expect(e.getByTestId("add-file")).toBeVisible();
    const editorMarker = `SHARED_WITH_VIEWER_${Date.now()}`;
    const eEditor = e.locator('[data-testid="editor"] .cm-content');
    await eEditor.click();
    await e.keyboard.press("ControlOrMeta+End");
    await e.keyboard.insertText(`\n// ${editorMarker}`);
    await expect(vEditor).toContainText(editorMarker);

    await a.reload();
    await a.getByTestId("share-button").click();
    await expect(a.getByTestId("share-link")).toHaveValue(viewerUrl);

    const revoke = "**/auth/capability-rooms/shares/revoke";
    await a.route(revoke, (route) => route.fulfill({ status: 503 }));
    a.once("dialog", (dialog) => void dialog.accept());
    await a.getByTestId("unshare-button").click();
    await expect(a.getByTestId("share-error")).toContainText(/couldn’t confirm/i);
    await expect(a.getByTestId("share-link")).toHaveValue(viewerUrl);
    await a.unroute(revoke);

    a.once("dialog", (dialog) => void dialog.accept());
    await a.getByTestId("unshare-button").click();
    await expect(a.getByTestId("share-button")).toHaveText("Share");
    await expect(v.getByTestId("share-link-unavailable")).toContainText(/no longer available/i);
    await expect(e.getByTestId("share-link-unavailable")).toContainText(/no longer available/i);
    await expect(eEditor).toHaveAttribute("contenteditable", "false");
    await expect(e.getByTestId("new-file-path")).toHaveCount(0);
    await expect(vEditor).toContainText(editorMarker);

    await a.reload();
    await a.getByTestId("share-button").click();
    await expect(a.getByTestId("start-share")).toBeVisible();
    await expect(a.getByTestId("share-link")).toHaveCount(0);
    await a.getByTestId("start-share").click();
    await expect(a.getByTestId("share-link")).toBeVisible();
    const newViewerUrl = await a.getByTestId("share-link").inputValue();
    expect(newViewerUrl).not.toEqual(viewerUrl);
  } finally {
    await ctxA.close();
    await ctxV.close();
    await ctxE.close();
  }
});

// C2 note: a live-drop e2e (Playwright `context.setOffline`) was tried but is
// unreliable — `setOffline` blocks NEW connections without severing an already
// -open WebSocket, so no `onStatus("disconnected")` fires and the "Reconnecting…"
// banner never appears within a bounded wait. The phase machine itself is proven
// deterministically in link-status.test.ts; the healthy-link old-path pin above
// (no banner on a live session) guards the wiring's silent path.

/**
 * M6 — stop-sharing is confirm-guarded. Cancelling the confirm leaves the live
 * session intact (the destructive teardown only runs on accept); the accept
 * path is covered by the unshare step of the main flow above.
 */
test("M6: cancelling the Stop-sharing confirm keeps the session live", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  // Share, then wait for the link (past H8's Connecting… gate).
  await page.getByTestId("share-button").click();
  await page.getByTestId("start-share").click();
  await expect(page.getByTestId("share-link")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("share-button")).toHaveText("Shared");

  // Attempt to stop sharing, but DISMISS the confirm → nothing happens.
  page.once("dialog", (d) => void d.dismiss());
  await page.getByTestId("unshare-button").click();

  // Still shared: the trigger stays "Shared" and the collab chip remains.
  await expect(page.getByTestId("share-button")).toHaveText("Shared");
  await expect(page.getByTestId("collab-indicator")).toBeVisible();
});
