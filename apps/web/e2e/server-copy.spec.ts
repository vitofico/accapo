import { openFilesDock } from "./files-dock.js";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { CollabProject, restoreDoc } from "@galley/collab";
import { FsCrdtStore } from "@galley/persistence";
import type { CapabilityRoomRecord } from "@galley/shared";
import {
  createNamedLibraryProject,
  skipDemoSeed,
  suppressCoachOverlay,
} from "./app-helpers.js";

/**
 * Server copies by default (ADR-0035), through the real doors: the real
 * web-server with OIDC sign-in (:4179, against the provider stub on :4180) and
 * the real auth-required relay (:1235) persisting to a scratch volume. Nothing
 * under `/auth` is mocked. Each test asserts what is left on that volume: the
 * room registry the web server writes and the document the relay stores.
 *
 * The anonymous test runs on the default stack (:4173), which has no sign-in.
 */

const WEB = "http://localhost:4179";
const COPY_DIR = process.env.GALLEY_E2E_COPY_DIR ?? "";
const DATA_DIR = join(COPY_DIR, "data");
const CRDT_DIR = join(COPY_DIR, "crdt");

/** Every room the web server registered, live or revoked. */
async function registeredRooms(): Promise<CapabilityRoomRecord[]> {
  const dir = join(DATA_DIR, "capability-rooms");
  const names = await readdir(dir).catch(() => [] as string[]);
  const rows = await Promise.all(
    names
      .filter((n) => n.endsWith(".json"))
      .map(async (n) => JSON.parse(await readFile(join(dir, n), "utf8"))),
  );
  return rows as CapabilityRoomRecord[];
}

const liveRoomsOf = async (projectId: string) =>
  (await registeredRooms()).filter(
    (r) => r.projectId === projectId && r.revokedAtMs === undefined,
  );

/** The text the relay holds on disk for a room ("" when it holds nothing). */
async function storedText(roomId: string): Promise<string> {
  const updates = await new FsCrdtStore(CRDT_DIR).loadUpdates(roomId);
  const project = new CollabProject(restoreDoc(updates));
  return project
    .snapshot()
    .files.map((f) => f.text)
    .join("\n");
}

/** The text the relay holds across EVERY room it stored anything for. */
async function everythingStored(): Promise<string> {
  const rooms = (await registeredRooms()).map((r) => r.roomId);
  return (
    await Promise.all(rooms.map((r) => storedText(r).catch(() => "")))
  ).join("\n");
}

/** A fresh browser profile, signed in through the provider stub. */
async function signedIn(
  browser: Browser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: WEB });
  const page = await context.newPage();
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/");
  await page.getByTestId("auth-signin-button").click();
  await expect(page.getByTestId("library-controls")).toBeVisible();
  return { context, page };
}

/** Create a blank project from the library; return to the library and return its id. */
async function createProject(page: Page, name: string): Promise<string> {
  await createNamedLibraryProject(page, name);
  const card = page.getByTestId("project-card").filter({ hasText: name });
  await expect(card).toBeVisible();
  return (await card.getAttribute("data-project-id"))!;
}

const card = (page: Page, projectId: string) =>
  page.locator(`[data-testid="project-card"][data-project-id="${projectId}"]`);

async function localProjectSnapshot(page: Page, projectId: string) {
  const updates = await page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("galley-local-project-v1-" + id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise<number[][]>((resolve, reject) => {
        const req = db.transaction("updates").objectStore("updates").getAll();
        req.onsuccess = () =>
          resolve(
            req.result.map((update) => Array.from(new Uint8Array(update))),
          );
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }, projectId);
  const project = new CollabProject(
    restoreDoc(updates.map((update) => Uint8Array.from(update))),
  );
  try {
    return project.snapshot();
  } finally {
    project.destroy();
  }
}

async function openAndType(page: Page, projectId: string, text: string) {
  await card(page, projectId).getByTestId("open-project").click();
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  // Keep the real line break and insert the marker in one editor update.
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(text);
  await expect(editor).toContainText(text);
  // Navigating away can abort queued IndexedDB writes. Establish that the
  // browser actually holds the whole source before testing copy or recovery.
  await expect
    .poll(async () =>
      (await localProjectSnapshot(page, projectId)).files
        .map((file) => file.text)
        .join("\n"),
    )
    .toContain(text);
}

test("copy discovery retries in place and a clean bookmark restores before any seed", async ({browser}) => {
  test.setTimeout(75_000);
  const first = await signedIn(browser);
  const id = await createProject(first.page, "Bookmark recovery");
  const marker = `bookmark-${Date.now()}`;
  let failures = 0;
  await first.page.route("**/auth/project-replicas", route => {
    if (failures < 2) {
      failures++;
      return route.fulfill({ status:503, body:"temporary failure" });
    }
    return route.continue();
  });
  try {
    await openAndType(first.page,id,marker);
    await expect.poll(()=>failures, {timeout:20_000}).toBe(2);
    await first.page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await expect(first.page.getByTestId("server-copy-status")).toHaveAttribute("data-state","server",{timeout:25_000});
    const rooms = await liveRoomsOf(id);
    expect(rooms).toHaveLength(1);
    await expect.poll(()=>storedText(rooms[0]!.roomId)).toContain(marker);
  } finally { await first.context.close(); }
  const fresh = await signedIn(browser);
  try {
    await fresh.page.goto("/p/" + id);
    await expect(fresh.page.locator('[data-testid="editor"] .cm-content')).toContainText(marker);
    const snapshot = await localProjectSnapshot(fresh.page,id);
    expect(snapshot.files).toHaveLength(1);
    expect(snapshot.files[0]?.text).toContain(marker);
  } finally { await fresh.context.close(); }
});

test("a signed-in person's project survives a wiped browser", async ({
  browser,
}) => {
  const marker = `survives-${Date.now()}`;
  const first = await signedIn(browser);
  const projectId = await createProject(first.page, "Thesis");
  await openAndType(first.page, projectId, marker);
  await expect(first.page.getByTestId("server-copy-status")).toHaveAttribute(
    "data-state",
    "server",
  );

  // Stored outcome: one live `copy` room for the project, and the relay's
  // volume holds the typed text for that room.
  const [room] = await liveRoomsOf(projectId);
  expect(room?.kind).toBe("copy");
  await expect.poll(() => storedText(room!.roomId)).toContain(marker);

  await uploadFigure(first.page);
  await expectHostedFigure(room!.roomId);

  // The browser's data is gone: a new profile has no IndexedDB, no
  // localStorage and no cookie. Only the account is the same.
  await first.context.close();
  const second = await signedIn(browser);
  await expect(second.page.getByTestId("project-card")).toHaveCount(0);
  const kept = second.page.locator(
    `[data-testid="connected-project-card"][data-project-id="${projectId}"]`,
  );
  await expect(kept).toContainText("Thesis");
  await kept.getByTestId("open-connected-project").click();

  // It is a project of this browser again, at its own address, with the text.
  await expect(second.page).toHaveURL(new RegExp(`/p/${projectId}$`));
  await expect(
    second.page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText(marker);
  expect(await readBrowserFigure(second.page, projectId)).toEqual([
    ...figureBytes,
  ]);
  await second.page.goto("/");
  await expect(card(second.page, projectId)).toContainText("Thesis");
  await second.context.close();
});

const figureBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const figureHash = createHash("sha256").update(figureBytes).digest("hex");

async function uploadFigure(page: Page) {
  await openFilesDock(page);
  await page.getByTestId("upload-binary-input").setInputFiles({
    name: "figure.png",
    mimeType: "image/png",
    buffer: figureBytes,
  });
}

async function expectHostedFigure(roomId: string) {
  await expect
    .poll(() =>
      readFile(join(CRDT_DIR, "assets", roomId, figureHash + ".bin")).catch(
        () => null,
      ),
    )
    .toEqual(figureBytes);
}

async function readBrowserFigure(page: Page, projectId: string) {
  return page.evaluate(
    async ({ projectId, hash }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("galley.blobs." + projectId);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<number[]>((resolve, reject) => {
          const request = db
            .transaction("blobs")
            .objectStore("blobs")
            .get(hash);
          request.onsuccess = () =>
            resolve(Array.from(request.result?.bytes ?? []));
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    },
    { projectId, hash: figureHash },
  );
}

test("the library checks a confirmed copy again only after its project changed", async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser);
  const sockets: string[] = [];
  page.on("websocket", (socket) => {
    if (socket.url().startsWith("ws://localhost:1235")) sockets.push(socket.url());
  });
  const saved = async (ids: string[]) => {
    for (const id of ids)
      await expect(card(page, id)).toContainText("Saved on this server");
  };
  const visit = async () => {
    sockets.length = 0;
    await page.goto("/");
  };
  try {
    const ids: string[] = [];
    for (const name of ["Alpha", "Beta", "Gamma"])
      ids.push(await createProject(page, name));
    await visit();
    await saved(ids);

    await visit();
    await saved(ids);
    expect(sockets).toEqual([]);

    const marker = `changed-${Date.now()}`;
    await openAndType(page, ids[1]!, marker);
    const [room] = await liveRoomsOf(ids[1]!);
    await visit();
    await expect.poll(() => sockets.length).toBe(1);
    expect(sockets[0]).toContain(room!.roomId);
    await saved(ids);
    expect(sockets).toHaveLength(1);
    expect(await storedText(room!.roomId)).toContain(marker);
  } finally {
    await context.close();
  }
});

test("a deleted project never reappears in the open library's server list", async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser);
  try {
    const projectId = await createProject(page, "Delete from this library");
    await openAndType(page, projectId, "Delete this server copy");
    await expect(page.getByTestId("server-copy-status")).toHaveAttribute(
      "data-state",
      "server",
    );
    const [replica] = await liveRoomsOf(projectId);
    if (replica?.kind !== "copy")
      throw new Error("Expected a live server copy");

    await page.goto("/");
    const held = card(page, projectId);
    // The library has loaded its own server list before the user deletes the row.
    await expect(held.getByTestId("server-copy-state")).toHaveAttribute(
      "data-state",
      "server",
    );
    const elsewhere = page.locator(
      `[data-testid="connected-project-card"][data-project-id="${projectId}"]`,
    );
    await held.getByTestId("project-menu").click();
    await held.getByRole("button", { name: "Pin project", exact: true }).click();
    await held.getByTestId("project-menu").click();
    await held.getByTestId("delete-project").click();
    await held.getByTestId("delete-project-confirm").click();
    await page.getByTestId("show-archived").check();
    const confirmDeletion = async () => {
      if (!(await held.getByTestId("delete-confirm").isVisible())) {
        await held.getByTestId("project-menu").click();
        await held.getByTestId("delete-project").click();
      }
      const scope = held.getByRole("checkbox", { name: /Also revoke sharing/ });
      if (!await scope.isChecked()) await scope.check();
      await held.getByTestId("delete-project-confirm").click();
    };

    const revokePath = "**/auth/capability-rooms/shares/revoke";
    await page.route(revokePath, (route) => route.fulfill({ status: 503 }));
    await confirmDeletion();
    await expect(page.getByTestId("library-notice")).toContainText(
      /Project kept|was not deleted/,
    );
    await expect(held).toBeVisible();
    expect(await liveRoomsOf(projectId)).toHaveLength(1);
    await page.unroute(revokePath);

    await confirmDeletion();
    await expect(held).toHaveCount(0);
    expect(await liveRoomsOf(projectId)).toHaveLength(0);
    await expect(elsewhere).toHaveCount(0);
    // Pins, recents and the per-project keys no longer name the project.
    await expect
      .poll(() => page.evaluate((id) => Object.entries(localStorage).filter((row) => row.join().includes(id)), projectId))
      .toEqual([]);
  } finally {
    await context.close();
  }
});

test("a project kept only in this browser is never written to the server", async ({
  browser,
}) => {
  const marker = `local-only-${Date.now()}`;
  const witness = `witness-${Date.now()}`;
  const { context, page } = await signedIn(browser);
  const optedOut = await createProject(page, "Private notes");
  const kept = await createProject(page, "Witness");

  await card(page, optedOut).getByTestId("project-menu").click();
  await page.getByTestId("toggle-server-copy").click();
  await page.getByTestId("confirm-keep-local").click();
  await expect(
    card(page, optedOut).getByTestId("server-copy-state"),
  ).toHaveAttribute("data-state", "local");
  await expect(page.getByTestId("library-notice")).toContainText(
    "“Private notes” is now kept only in this browser.",
  );

  await openAndType(page, optedOut, marker);
  await expect(page.getByTestId("server-copy-status")).toHaveAttribute(
    "data-state",
    "local",
  );

  // Positive control on the same servers: a project that was NOT opted out
  // reaches the volume, so the silence below is not a dead relay.
  await page.goto("/");
  await openAndType(page, kept, witness);
  const [room] = await liveRoomsOf(kept);
  await expect.poll(() => storedText(room!.roomId)).toContain(witness);

  expect(
    (await registeredRooms()).filter((r) => r.projectId === optedOut),
  ).toEqual([
    expect.objectContaining({
      copyDisabled: true,
      revokedAtMs: expect.any(Number),
    }),
  ]);
  const second = await signedIn(browser);
  const blocked = await second.page.evaluate(async (id) => {
    const rooms = await (await fetch("/auth/project-replicas")).json();
    const response = await fetch("/auth/capability-rooms", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: id,
        kind: "copy",
        roomId: "share-" + crypto.randomUUID(),
      }),
    });
    return { localOnly: rooms.localOnly.includes(id), status: response.status };
  }, optedOut);
  expect(blocked).toEqual({ localOnly: true, status: 403 });
  await second.context.close();
  expect(await everythingStored()).not.toContain(marker);
  await context.close();
});

test("the first library backup preserves an already deleted asset for recovery", async ({
  browser,
}) => {
  const marker = `backlog-${Date.now()}`;
  const first = await signedIn(browser);

  // A project from before the server kept copies: it has text in this browser
  // and nothing on the server. The server refuses to list or register copies
  // while it is written.
  const offline = (route: import("@playwright/test").Route) =>
    route.fulfill({ status: 503, json: { ok: false } });
  await first.context.route("**/auth/project-replicas", offline);
  await first.context.route("**/auth/capability-rooms", offline);
  const projectId = await createProject(first.page, "Old paper");
  await openAndType(first.page, projectId, marker);
  await expect(first.page.getByTestId("server-copy-status")).toHaveAttribute(
    "data-state",
    "unconfirmed",
  );
  await uploadFigure(first.page);
  const binary = first.page.locator(
    '[data-testid="project-binary-file"][data-path="/figure.png"]',
  );
  await expect(binary).toBeVisible();
  await first.page
    .locator('[data-testid="delete-binary"][data-path="/figure.png"]')
    .click();
  await expect(binary).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await localProjectSnapshot(first.page, projectId)).binaryFiles,
    )
    .toEqual([expect.objectContaining({ hash: figureHash, deleted: true })]);
  expect(await liveRoomsOf(projectId)).toEqual([]);

  // Visiting the library is enough: the project is not opened again, and the
  // page is not reloaded when the connection comes back.
  await first.page.goto("/");
  const copyState = card(first.page, projectId).getByTestId("server-copy-state");
  await expect(copyState).toHaveAttribute("data-state", "unconfirmed");
  await first.context.unroute("**/auth/project-replicas");
  await first.context.unroute("**/auth/capability-rooms");
  await first.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(copyState).toHaveAttribute("data-state", "server");
  const [room] = await liveRoomsOf(projectId);
  expect(room?.kind).toBe("copy");
  await expect.poll(() => storedText(room!.roomId)).toContain(marker);
  await expectHostedFigure(room!.roomId);
  await first.context.close();

  const second = await signedIn(browser);
  const kept = second.page.locator(
    `[data-testid="connected-project-card"][data-project-id="${projectId}"]`,
  );
  await expect(kept).toContainText("Old paper");
  await kept.getByTestId("open-connected-project").click();
  await expect(second.page).toHaveURL(new RegExp(`/p/${projectId}$`));
  await expect
    .poll(
      async () =>
        (await localProjectSnapshot(second.page, projectId)).binaryFiles,
    )
    .toEqual([expect.objectContaining({ hash: figureHash, deleted: true })]);
  expect(await readBrowserFigure(second.page, projectId)).toEqual([
    ...figureBytes,
  ]);
  await second.context.close();
});

test("a changed profile can recover a surviving project locally", async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser);
  await context.route("**/auth/project-replicas", (route) =>
    route.fulfill({ status: 503 }),
  );
  const marker = "surviving-local-document";
  const id = await createProject(page, "Earlier profile");
  await openAndType(page, id, marker);
  await expect(page.getByTestId("server-copy-status")).toHaveAttribute(
    "data-state",
    "unconfirmed",
  );
  await page.evaluate(() => localStorage.removeItem("galley.localProfile"));
  await context.unroute("**/auth/project-replicas");
  await page.goto("/");
  await expect(card(page, id)).toHaveCount(0);
  await page.getByRole("button", { name: "Storage & recovery" }).click();
  await page
    .getByText("Recover projects from this browser", { exact: true })
    .click();
  await page.getByRole("button", { name: "Recover Earlier profile" }).click();
  await card(page, id).getByTestId("open-project").click();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText(marker);
  await expect(page.getByTestId("server-copy-status")).toHaveAttribute(
    "data-state",
    "local",
  );
  expect(await liveRoomsOf(id)).toEqual([]);
  await context.close();
});

test("without an account nothing reaches a server", async ({ page }) => {
  const sockets: string[] = [];
  const authCalls: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/auth/"))
      authCalls.push(req.url());
  });
  const before = (await registeredRooms()).length;
  const marker = `anonymous-${Date.now()}`;

  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/");
  await expect(page.getByTestId("library-local-only")).toBeVisible();
  const projectId = await createProject(page, "Anonymous draft");
  await expect(
    card(page, projectId).getByTestId("server-copy-state"),
  ).toHaveCount(0);
  await openAndType(page, projectId, marker);
  await expect(page.getByTestId("server-copy-status")).toHaveAttribute(
    "data-state",
    "local",
  );
  // Back through the library, where a signed-in browser would upload.
  await page.goto("/");
  await expect(card(page, projectId)).toBeVisible();
  await page.waitForTimeout(1000);

  expect(sockets).toEqual([]);
  expect(authCalls).toEqual([]);
  expect((await registeredRooms()).length).toBe(before);
  expect(await everythingStored()).not.toContain(marker);
});

test("a stale server listing cannot recreate a permanently deleted project or enqueue its upload", async ({
  browser,
}) => {
  const { context, page } = await signedIn(browser);
  try {
    const projectId = await createProject(page, "Late deleted listing");
    await openAndType(page, projectId, "Persist before deletion");
    await expect(page.getByTestId("server-copy-status")).toHaveAttribute(
      "data-state",
      "server",
    );
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    let captured!: () => void;
    const listed = new Promise<void>((resolve) => {
      captured = resolve;
    });
    let first = true;
    let uploadsAfterDeletion = 0;
    let deleting = false;
    await page.route("**/auth/capability-rooms", (route) => {
      if (
        deleting &&
        route.request().method() === "POST" &&
        route.request().postDataJSON()?.projectId === projectId
      )
        uploadsAfterDeletion++;
      return route.continue();
    });
    await page.route("**/auth/project-replicas", async (route) => {
      if (!first) {
        await route.continue();
        return;
      }
      first = false;
      const response = await route.fetch();
      captured();
      await delayed;
      await route.fulfill({ response });
    });
    await page.goto("/library");
    await listed;
    const held = card(page, projectId);
    await held.getByTestId("project-menu").click();
    await held.getByTestId("delete-project").click();
    await held.getByTestId("delete-project-confirm").click();
    await page.getByTestId("show-archived").check();
    deleting = true;
    await held.getByTestId("project-menu").click();
    await held.getByTestId("delete-project").click();
    const remote = held.getByRole("checkbox", { name: /Also revoke sharing/ });
    if (!(await remote.isChecked())) await remote.check();
    await expect(remote).toBeChecked();
    await held.getByTestId("delete-project-confirm").click();
    await expect(held).toHaveCount(0);
    const delivered = page.waitForResponse((response) =>
      response.url().endsWith("/auth/project-replicas"),
    );
    release();
    await delivered;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await expect(
      page.locator(
        `[data-testid="connected-project-card"][data-project-id="${projectId}"]`,
      ),
    ).toHaveCount(0);
    expect(await liveRoomsOf(projectId)).toHaveLength(0);
    expect(uploadsAfterDeletion).toBe(0);
  } finally {
    await context.close();
  }
});
