import { test, expect, type Locator, type Page, type Route } from "@playwright/test";
import { blockClipboard, seedProjects } from "./idb-helpers.js";

/**
 * Hosted connector settings (ADR-0033 §1, §3), in a real browser.
 *
 * `addInitScript` stands in for the web-server's /config.js and the `/auth/*`
 * routes are answered by interception (the auth-gate.spec.ts pattern), so the
 * card is driven without an IdP or a relay:
 *   - by default it does not exist: Agent Access is the one card it always was;
 *   - where the operator enabled it, a connected project can be switched
 *     between Ask and Auto and disconnected, and the card says what a server
 *     copy means before anything is connected.
 */

const ROOM = "share-0123456789abcdef0123456789abcdef";
const ME = {
  authenticated: true,
  userId: "oidc:e2e-user",
  display: "Ada Lovelace",
};

async function signedIn(page: Page, hostedConnector: boolean) {
  await page.addInitScript((enabled) => {
    (window as unknown as { __GALLEY_CONFIG__?: unknown }).__GALLEY_CONFIG__ = {
      auth: true,
      ...(enabled ? { hostedConnector: true } : {}),
    };
  }, hostedConnector);
  await page.route("**/auth/me", (route) =>
    route.fulfill({ status: 200, json: ME }),
  );
}

test("off by default: Agent Access shows no hosted connector", async ({
  page,
}) => {
  await signedIn(page, false);
  await page.goto("/settings#agent-access");
  await expect(page.getByTestId("agent-access-enable")).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByTestId("agent-access-routes")).toHaveCount(0);
  await expect(page.getByTestId("hosted-connector-projects")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Hosted connector" }),
  ).toHaveCount(0);
});

test("enabled: a connected project can change review mode and be disconnected", async ({
  page,
}) => {
  await signedIn(page, true);
  let projects = [
    {
      roomId: ROOM,
      projectId: "proj-elsewhere",
      reviewMode: "ask",
      connectedAtMs: 1,
    },
  ];
  const posts: { url: string; body: unknown }[] = [];
  await page.route("**/auth/connector/projects", (route) =>
    route.fulfill({ status: 200, json: { ok: true, projects } }),
  );
  await page.route(
    `**/auth/connector/projects/${ROOM}/review-mode`,
    (route) => {
      const body = route.request().postDataJSON() as { reviewMode: string };
      posts.push({ url: route.request().url(), body });
      projects = [{ ...projects[0]!, reviewMode: body.reviewMode }];
      return route.fulfill({ status: 200, json: { ok: true } });
    },
  );
  await page.route(`**/auth/capability-rooms/${ROOM}/revoke`, (route) => {
    posts.push({ url: route.request().url(), body: null });
    projects = [];
    return route.fulfill({ status: 200, json: { ok: true } });
  });

  await page.goto("/settings#agent-access");
  await expect(page.getByTestId("agent-access-routes")).toContainText("remote client");
  // Both ways in are named, and the cost of this one is stated up front.
  await expect(page.getByRole("heading", { name: "Local bridge" })).toBeVisible(
    {
      timeout: 60_000,
    },
  );
  await expect(
    page.getByRole("heading", { name: "Hosted connector" }),
  ).toBeVisible();
  await expect(
    page.getByText("keeps a copy of it on this server"),
  ).toBeVisible();

  const list = page.getByTestId("hosted-connector-projects");
  const mode = list.getByTestId("hosted-connector-mode");
  await expect(mode).toHaveValue("ask");
  await mode.selectOption("auto");
  await expect(mode).toHaveValue("auto");
  expect(posts[0]?.body).toEqual({ reviewMode: "auto" });

  // Without server copies for every project, Disconnect erases this one: it asks
  // first, and declining sends nothing.
  const disconnect = list.getByRole("button", { name: "Disconnect proj-elsewhere (not on this device)", exact: true });
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("proj-elsewhere");
    void dialog.dismiss();
  });
  await disconnect.click();
  await expect(disconnect).toBeEnabled();
  expect(posts).toHaveLength(1);
  page.once("dialog", (dialog) => void dialog.accept());
  await disconnect.click();
  await expect(list.getByTestId("hosted-connector-mode")).toHaveCount(0);
  expect(posts[1]?.url).toContain(`/auth/capability-rooms/${ROOM}/revoke`);
});

test("enabled, with a server that applies: the card says how to undo and lists what was applied", async ({
  page,
}) => {
  await signedIn(page, true);
  await page.route("**/auth/connector/projects", (route) =>
    route.fulfill({
      status: 200,
      json: {
        ok: true,
        appliesChanges: true,
        projects: [
          { roomId: ROOM, projectId: "proj-elsewhere", reviewMode: "auto", connectedAtMs: 1 },
        ],
      },
    }),
  );
  await page.route("**/auth/connector/tokens", (route) =>
    route.fulfill({
      status: 200,
      json: {
        ok: true,
        tokens: [
          { tokenId: "aaaaaaaaaaaaaaaa", name: "Claude chat", createdAtMs: 1, expiresAtMs: 2e12 },
        ],
      },
    }),
  );
  await page.route(`**/auth/connector/projects/${ROOM}/activity`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        ok: true,
        changes: [
          {
            version: 1,
            changeId: "c1",
            state: "applied",
            atMs: 1_800_000_000_000,
            tokenId: "aaaaaaaaaaaaaaaa",
            request: "Tighten the opening",
            files: ["/main.typ"],
            ops: 1,
            bytes: 40,
            checkpointId: `${"1".repeat(13)}-${"a".repeat(64)}`,
            restorable: true,
          },
        ],
      },
    }),
  );
  await page.goto("/settings#agent-access");
  await expect(page.getByTestId("hosted-connector-status-note")).toContainText(
    "undone, not prevented",
    { timeout: 60_000 },
  );
  const activity = page.getByTestId("hosted-connector-activity");
  await activity.locator("summary").click();
  await expect(activity.locator("li")).toContainText(
    "“Tighten the opening” (/main.typ, applied), asked by Claude chat",
  );
  await expect(activity.locator("li")).toContainText("restore its checkpoint from History");

  // On a phone the name stays readable and the change list gets the whole row.
  await page.setViewportSize({ width: 360, height: 800 });
  const row = page.locator('.settings-identity-row[data-project-id="proj-elsewhere"]');
  const width = async (target: Locator) => (await target.boundingBox())!.width;
  expect(await width(row.getByRole("textbox"))).toBeGreaterThanOrEqual(192);
  expect(await width(activity)).toBeCloseTo(await width(row), 0);
});

test("the card shows its state, lists connected projects first and loads the tokens once", async ({
  page,
}) => {
  await signedIn(page, true);
  const connected = (projectId: string, room: string, name?: string) => ({
    roomId: `share-${room.repeat(32)}`,
    projectId,
    ...(name ? { name } : {}),
    reviewMode: "auto",
    connectedAtMs: 1,
  });
  let projects = [connected("zeta", "a"), connected("eta", "b", "Eta")];
  let release: (() => void) | undefined;
  const list = (route: Route) =>
    route.fulfill({ json: { ok: true, appliesChanges: true, projects } });
  let answer = list;
  await page.route("**/auth/connector/projects", (route) => answer(route));
  await page.route("**/auth/capability-rooms", (route) => {
    projects = [...projects, connected("beta", "c")];
    return route.fulfill({ json: { ok: true } });
  });
  let tokenLists = 0;
  await page.route("**/auth/connector/tokens", (route) => {
    tokenLists++;
    return route.fulfill({
      json: {
        ok: true,
        tokens: [{ tokenId: "a".repeat(16), name: "Claude chat", createdAtMs: 1, expiresAtMs: 2e12 }],
      },
    });
  });
  const activityRooms: string[] = [];
  let releaseActivity = () => {};
  const activityReady = new Promise<void>((resolve) => { releaseActivity = resolve; });
  await page.route("**/auth/connector/projects/*/activity", async (route) => {
    activityRooms.push(route.request().url());
    await activityReady;
    await route.fulfill({
      json: {
        ok: true,
        changes: [{
          version: 1, changeId: "c1", state: "applied", atMs: 1_800_000_000_000, tokenId: "a".repeat(16),
          request: "Tighten", files: ["/main.typ"], ops: 1, bytes: 40,
          checkpointId: `${"1".repeat(13)}-${"a".repeat(64)}`, restorable: true,
        }],
      },
    });
  });

  await page.goto("/settings#agent-access");
  const card = page.getByTestId("hosted-connector-projects");
  await expect(card.getByLabel("Project name")).toHaveCount(2, { timeout: 60_000 });
  await seedProjects(page, [
    { id: "beta", name: "Beta" },
    { id: "zeta", name: "Zeta" },
    { id: "alpha", name: "Alpha" },
  ]);

  // Slow, then failed, then answered.
  answer = async (route) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ status: 503, json: {} });
  };
  await page.reload();
  await expect(card.getByRole("status")).toHaveText("Loading projects…");
  await expect.poll(() => release !== undefined).toBe(true);
  release!();
  await expect(page.getByTestId("hosted-connector-error")).toContainText("did not answer");
  await expect(card.getByRole("status")).toHaveCount(0);
  answer = list;
  tokenLists = 0;
  await page.getByTestId("hosted-connector-retry").click();
  await expect(page.getByTestId("hosted-connector-error")).toHaveCount(0);

  const names = () =>
    card.getByLabel("Project name").evaluateAll((fields) =>
      fields.map((field) => (field as HTMLInputElement).value));
  await expect.poll(names).toEqual(["Eta (not on this device)", "Zeta", "Alpha", "Beta"]);
  // Connecting a project does not move its row until the next visit.
  await card.getByRole("button", { name: "Connect Beta" }).click();
  await expect(card.getByRole("button", { name: "Disconnect Beta" })).toBeEnabled();
  expect(await names()).toEqual(["Eta (not on this device)", "Zeta", "Alpha", "Beta"]);

  const changes = card.getByTestId("hosted-connector-activity");
  await changes.nth(0).locator("summary").click();
  await expect(changes.nth(0).getByRole("status")).toHaveText("Loading changes…");
  await changes.nth(1).locator("summary").click();
  releaseActivity();
  await expect(changes.nth(0).locator("li")).toContainText("asked by Claude chat");
  await expect(changes.nth(1).locator("li")).toContainText("asked by Claude chat");
  await expect(changes.nth(0).getByRole("status")).toHaveCount(0);
  expect(activityRooms).toHaveLength(2);
  expect(tokenLists).toBe(0);

  await page.reload();
  await expect.poll(names).toEqual(["Beta", "Eta (not on this device)", "Zeta", "Alpha"]);
});

test("enabled: a token is created, shown once, listed without its secret, and revoked", async ({
  page,
}) => {
  await signedIn(page, true);
  await page.route("**/auth/connector/projects", (route) =>
    route.fulfill({ status: 200, json: { ok: true, projects: [], appliesChanges: true, projectCreation: true } }),
  );
  const info = {
    createProjects: true,
    tokenId: "aaaaaaaaaaaaaaaa",
    name: "Claude chat",
    createdAtMs: 1_800_000_000_000,
    expiresAtMs: 1_807_776_000_000,
  };
  const secret = `gly_${"A".repeat(43)}`;
  let tokens: (typeof info)[] = [];
  const created: unknown[] = [];
  await page.route("**/auth/connector/tokens", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ status: 200, json: { ok: true, tokens } });
    created.push(route.request().postDataJSON());
    tokens = [info];
    return route.fulfill({
      status: 200,
      json: { ok: true, token: secret, ...info },
    });
  });
  await page.route(
    `**/auth/connector/tokens/${info.tokenId}/revoke`,
    (route) => {
      tokens = [];
      return route.fulfill({ status: 200, json: { ok: true } });
    },
  );

  await page.goto("/settings#agent-access");
  const create = page.getByTestId("connector-token-create");
  await expect(create).toBeDisabled({ timeout: 60_000 }); // a token needs a name
  await expect(page.getByTestId("hosted-connector-projects")).toHaveText(/No projects yet/);
  await expect(page.getByTestId("connector-tokens")).toHaveText("No access tokens yet.");
  await page.getByTestId("connector-token-name").fill("Claude chat");
  await page.getByTestId("connector-token-lifetime").selectOption("30");
  const permission = page.getByRole("checkbox", { name: /Allow this new token/ });
  await expect(permission).not.toBeChecked();
  await permission.check();
  await page.getByTestId("connector-token-name").press("Enter");
  await expect(permission).not.toBeChecked();

  await expect(page.getByTestId("connector-token-secret")).toHaveValue(secret);
  const endpoint = new URL("/mcp", page.url()).href;
  await expect(page.getByLabel("Hosted MCP address", { exact: true })).toHaveValue(endpoint);
  await expect(page.getByLabel("Hosted Codex command", { exact: true })).toHaveValue(
    `codex mcp add accapo-hosted --url ${endpoint} --bearer-token-env-var ACCAPO_MCP_TOKEN`,
  );
  // The paste-ready address for chat apps that cannot send a header.
  await expect(page.getByTestId("connector-token-address")).toHaveValue(
    new RegExp(`^https?://[^/]+/mcp/${secret}$`),
  );
  await expect(page.getByTestId("connector-token-created")).toContainText(
    "only this once",
  );
  // Shown once, so a blocked clipboard must not look like a copy.
  await blockClipboard(page);
  await page.getByRole("button", { name: "Copy New access token" }).click();
  await expect(page.getByTestId("connector-token-secret")).toBeFocused();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(secret);
  await expect(page.getByRole("button", { name: "Copy New access token" })).toHaveText("Copy manually");
  await expect(page.getByRole("status").filter({ hasText: "copy it by hand" })).toHaveCount(1);
  expect(created).toEqual([{ name: "Claude chat", expiresInDays: 30, createProjects: true }]);
  // The list names the token and never carries the secret.
  const row = page.getByTestId("connector-tokens").getByLabel("Token name");
  await expect(row).toHaveValue("Claude chat");
  await expect(row).toHaveAccessibleDescription(/^Can create Auto projects · Expires /);
  await expect(page.getByTestId("connector-tokens")).not.toContainText("gly_");

  const revoke = page.getByRole("button", { name: "Revoke Claude chat", exact: true });
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("Claude chat");
    void dialog.dismiss();
  });
  await revoke.click();
  await expect(revoke).toBeEnabled();
  expect(tokens).toHaveLength(1);
  page.once("dialog", (dialog) => void dialog.accept());
  await revoke.click();
  await expect(
    page.getByTestId("connector-tokens").getByLabel("Token name"),
  ).toHaveCount(0);
  // A revoked token has nothing left to copy.
  await expect(page.getByTestId("connector-token-secret")).toHaveCount(0);
  await expect(page.getByTestId("connector-token-address")).toHaveCount(0);

  await page.getByTestId("connector-token-name").fill("Claude chat");
  await create.click();
  await expect(page.getByTestId("connector-token-secret")).toHaveValue(secret);
  await page.getByRole("button", { name: "Done, hide token" }).click();
  await expect(page.getByTestId("connector-token-secret")).toHaveCount(0);
  await expect(page.getByTestId("connector-token-name")).toBeFocused();
  // The secret is not re-fetchable: a reload shows no token and no secret.
  await page.reload();
  await expect(page.getByTestId("connector-token-create")).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByTestId("connector-token-secret")).toHaveCount(0);
});
