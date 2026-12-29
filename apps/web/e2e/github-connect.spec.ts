import { chooseWorkspaceAction } from "./workspace-actions.js";
import { test, expect, type Page, type Route } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/**
 * Connect GitHub — device-scoped PAT + PER-PROJECT repo target, fully offline:
 * every `api.github.com` call is route-intercepted (plus its CORS preflights),
 * no real network. Unified-git-sync (2026-06-18) makes the panel
 * destination-first; this spec pins:
 *   - Settings holds the DEVICE credential only: paste PAT → Validate → the
 *     resolved login shows; Disconnect clears it; there is NO repo selection here.
 *   - the project Git panel's destination chooser ALWAYS offers GitHub; with no
 *     connection, picking it shows the INLINE connect (no Settings bounce);
 *   - after connecting, the repo picker persists this project's target and lands
 *     on the configured destination card (with Push / Fetch / Change);
 *   - a bad token surfaces the typed error and the PAT NEVER appears in the DOM
 *     (the redaction invariant, same sentinel discipline as git-sync).
 *
 * NOTE: the LIVE GitHub push/fetch API-sequence round-trip is asserted by the
 * coordinator's e2e once `ProjectApp`'s onPush/onFetch dispatch by destination
 * kind — from this lane the panel routes Push/Fetch through those injected props
 * but the GitHub branch of the dispatch is wired in ProjectApp (a frozen file).
 */

const TOKEN = "ghp_E2E_SENTINEL_NEVER_RENDER_4242";
const API = "https://api.github.com";

/** CORS headers for fulfilled cross-origin responses (the app calls api.github.com). */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, x-github-api-version",
};

function fulfillJson(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    headers: { ...CORS, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The repository octocat/paper exists, but nothing was pushed to its branch yet. */
function fulfillMissingBranch(route: Route) {
  return new URL(route.request().url()).pathname === "/repos/octocat/paper"
    ? fulfillJson(route, 200, { name: "paper" })
    : fulfillJson(route, 404, { message: "No such branch" });
}

/** True for the CORS preflight; fulfilled empty so the real call proceeds. */
function handlePreflight(route: Route): boolean {
  if (route.request().method() === "OPTIONS") {
    void route.fulfill({ status: 204, headers: CORS });
    return true;
  }
  return false;
}

/** Seed the DEVICE connection (token+login) before any page script runs. */
async function seedConnection(page: Page) {
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    ["galley.githubConnect", JSON.stringify({ token: TOKEN, login: "octocat" })],
  );
}

test("changing the target in another tab discards approval without publishing", async ({page,context}) => {
  const writes:string[] = [];
  await seedConnection(page);
  await page.route(`${API}/**`, async route => {
    if (handlePreflight(route)) return;
    if (route.request().method() !== "GET") writes.push(route.request().method());
    return fulfillMissingBranch(route);
  });
  await gotoEditor(page,{id:"cross-tab-git"});
  await page.evaluate(()=>{
    localStorage.setItem("galley.sync-destination.v1.cross-tab-git","github");
    localStorage.setItem("galley.github-repo.v1.cross-tab-git",JSON.stringify({owner:"octocat", name:"paper", branch:"main"}));
  });
  await chooseWorkspaceAction(page,"git-sync");
  await page.getByTestId("git-sync-push").click();
  await expect(page.getByTestId("git-push-review")).toContainText("octocat/paper");
  const other = await context.newPage();
  await other.goto("/");
  await other.evaluate(()=>localStorage.setItem("galley.github-repo.v1.cross-tab-git",JSON.stringify({owner:"octocat",name:"notes",branch:"review"})));
  await expect(page.getByTestId("git-dest-summary-repo")).toContainText("octocat/notes");
  await expect(page.getByTestId("git-push-confirm")).toHaveCount(0);
  expect(writes).toEqual([]);
});

/** GET /user route → the resolved login (the only call the config flow makes). */
async function routeUser(page: Page) {
  await page.route(`${API}/**`, async (route) => {
    if (handlePreflight(route)) return;
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "GET" && path === "/user") {
      return fulfillJson(route, 200, { login: "octocat" });
    }
    return fulfillJson(route, 500, { message: `unrouted ${req.method()} ${path}` });
  });
}

test("settings: a classic token without the repo scope connects with a warning", async ({ page }) => {
  await page.route(`${API}/user`, (route) =>
    handlePreflight(route) || route.fulfill({
      status: 200,
      headers: { ...CORS, "access-control-expose-headers": "X-OAuth-Scopes", "x-oauth-scopes": "read:user", "content-type": "application/json" },
      body: JSON.stringify({ login: "octocat" }),
    }),
  );
  await page.goto("/settings");
  await page.getByTestId("github-token-input").fill(TOKEN);
  await page.getByTestId("github-validate").click();
  await expect(page.getByTestId("github-login")).toHaveText("octocat");
  await expect(page.getByTestId("github-status")).toContainText("no repo scope, so pushes will fail");
});

test("settings: paste PAT → Validate shows the login; Disconnect clears; no repo selection here", async ({
  page,
}) => {
  await routeUser(page);

  await page.goto("/settings");
  const section = page.getByTestId("settings-section-github");
  await expect(section).toBeVisible({ timeout: 30_000 });

  // Honest copy: the token stays in this browser; the needed scope is named.
  await expect(section).toContainText(/stored in this browser only/i);
  await expect(section).toContainText(/repo|Contents/);

  // Paste + Validate → the resolved login shows; the password input clears.
  await page.getByTestId("github-token-input").fill(TOKEN);
  await page.getByTestId("github-validate").click();
  await expect(page.getByTestId("github-login")).toHaveText("octocat");
  await expect(page.getByTestId("github-status")).toHaveAttribute("data-ok", "true");
  await expect(page.getByTestId("github-disconnect")).toBeFocused();
  await expect(section).toContainText("Fetch brings remote changes back");
  await expect(section).not.toContainText(/never fetches|ends when you reload/);

  // The repo selection is NOT on the device-scoped Settings card — it's per-project.
  await expect(page.getByTestId("github-repo-owner")).toHaveCount(0);
  await expect(page.getByTestId("github-repo-save")).toHaveCount(0);

  // The connection survives a reload; the token never renders.
  await page.reload();
  await expect(page.getByTestId("github-login")).toHaveText("octocat", { timeout: 30_000 });
  expect(await page.content()).not.toContain(TOKEN);

  // Disconnect wipes it: back to the paste-a-PAT state.
  await page.getByTestId("github-disconnect").click();
  await expect(page.getByTestId("github-token-input")).toBeFocused();
  await expect(page.getByTestId("github-login")).toHaveCount(0);

  // Not remembered: the card says that a reload ends it, and it does.
  await page.getByRole("checkbox", { name: "Remember GitHub on this device" }).uncheck();
  await page.getByTestId("github-token-input").fill(TOKEN);
  await page.getByTestId("github-validate").click();
  await expect(section).toContainText("octocat. This connection ends when you reload the page.");
  await page.reload();
  await expect(page.getByTestId("github-token-input")).toBeVisible({ timeout: 30_000 });
});

test("chooser always offers GitHub; with no connection, picking it shows the inline connect", async ({
  page,
}) => {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await chooseWorkspaceAction(page, "git-sync");
  await expect(page.getByTestId("git-sync-panel")).toBeVisible();

  // Destination-first: the chooser offers both kinds regardless of connection.
  await expect(page.getByTestId("git-dest-chooser")).toBeVisible();
  await expect(page.getByTestId("git-dest-github")).toBeVisible();

  // Pick GitHub with no stored connection → the inline connect (no Settings bounce).
  await page.getByTestId("git-dest-github").click();
  await expect(page.getByTestId("git-sync-connect")).toBeVisible();
  await expect(page.getByTestId("github-token-input")).toBeVisible();
  // The repo picker is hidden until connected.
  await expect(page.getByTestId("github-repo-owner")).toHaveCount(0);
});

test("inline connect → pick the per-project repo → land on the configured card", async ({
  page,
}) => {
  await routeUser(page);

  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await chooseWorkspaceAction(page, "git-sync");
  await expect(page.getByTestId("git-sync-panel")).toBeVisible();

  // Pick GitHub → inline connect → paste PAT → Connect.
  await page.getByTestId("git-dest-github").click();
  await page.getByTestId("github-token-input").fill(TOKEN);
  await page.getByTestId("github-validate").click();

  // Connected → the repo picker renders, owner prefilled from the login.
  await expect(page.getByTestId("git-sync-github")).toBeVisible();
  await expect(page.getByTestId("github-repo-owner")).toHaveValue("octocat");

  // Choose this project's repository and save it → the configured card.
  await expect(page.getByTestId("github-repo-name")).toBeFocused();
  await page.getByTestId("github-repo-name").fill("paper");
  await page.getByTestId("github-repo-name").press("Enter");
  await expect(page.getByTestId("git-dest-configured")).toBeVisible();
  await expect(page.getByTestId("git-dest-summary-repo")).toContainText("octocat/paper");
  await expect(page.getByTestId("git-dest-summary-branch")).toContainText("main");
  await expect(page.getByTestId("git-dest-summary-identity")).toContainText("octocat");
  await expect(page.getByTestId("git-sync-push")).toBeVisible();
  await expect(page.getByTestId("git-sync-fetch")).toBeVisible();

  // The destination persists for THIS project across a reopen (per-project + kind).
  await page.getByTestId("git-sync-panel").getByRole("button", { name: "Close" }).click();
  await chooseWorkspaceAction(page, "git-sync");
  await expect(page.getByTestId("git-dest-configured")).toBeVisible();
  await expect(page.getByTestId("git-dest-summary-repo")).toContainText("octocat/paper");

  // The token is nowhere in the DOM.
  expect(await page.content()).not.toContain(TOKEN);
});

test("pre-seeded connection: picking GitHub goes straight to the repo picker", async ({
  page,
}) => {
  await seedConnection(page);

  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await chooseWorkspaceAction(page, "git-sync");
  await page.getByTestId("git-dest-github").click();

  // Already connected → no inline connect; straight to the repo picker.
  await expect(page.getByTestId("git-sync-connect")).toHaveCount(0);
  await expect(page.getByTestId("git-sync-github")).toBeVisible();
  await expect(page.getByTestId("github-repo-owner")).toHaveValue("octocat");
  await expect(page.getByTestId("git-sync-github-identity")).toHaveText("Connected as octocat");
  // Phone keyboards must not capitalise or correct a repository name.
  for (const field of ["owner", "name", "branch"]) {
    await expect(page.getByTestId(`github-repo-${field}`)).toHaveAttribute("autocapitalize", "none");
    await expect(page.getByTestId(`github-repo-${field}`)).toHaveAttribute("autocorrect", "off");
  }

  await page.getByTestId("github-repo-name").fill("paper");
  await page.getByTestId("github-repo-save").click();
  await expect(page.getByTestId("git-dest-configured")).toBeVisible();
  await expect(page.getByTestId("git-dest-summary-repo")).toContainText("octocat/paper");

  // Token stays out of the DOM.
  expect(await page.content()).not.toContain(TOKEN);
});

test("GitHub fetch round-trip: ref → commit → tree → blob surfaces an Accept-gated candidate, then imports", async ({
  page,
}) => {
  // The coordinator's piece (see the NOTE above): with ProjectApp dispatching by
  // destination kind, a GitHub destination's Fetch reads the repo tree via the
  // REST Git Data API and routes it through the SAME Accept-gated compare overlay
  // as the generic git path — never a silent apply.
  const REMOTE_FILE = "main.typ";
  const REMOTE_TEXT = "= Hello from GitHub\n\nFetched over REST — café ☕";
  const b64 = (s: string) => Buffer.from(s, "utf-8").toString("base64");

  await page.route(`${API}/**`, async (route) => {
    if (handlePreflight(route)) return;
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const search = new URL(req.url()).search;
    if (req.method() === "GET" && path === "/user") {
      return fulfillJson(route, 200, { login: "octocat" });
    }
    if (path === "/repos/octocat/paper/git/ref/heads/main") {
      return fulfillJson(route, 200, { object: { sha: "commit-sha" } });
    }
    if (path === "/repos/octocat/paper/git/commits/commit-sha") {
      return fulfillJson(route, 200, { tree: { sha: "tree-sha" } });
    }
    if (path === "/repos/octocat/paper/git/trees/tree-sha" && search.includes("recursive=1")) {
      return fulfillJson(route, 200, {
        truncated: false,
        tree: [
          {
            path: REMOTE_FILE,
            type: "blob",
            sha: "blob-1",
            size: Buffer.byteLength(REMOTE_TEXT, "utf-8"),
          },
        ],
      });
    }
    if (path === "/repos/octocat/paper/git/blobs/blob-1") {
      return fulfillJson(route, 200, { content: b64(REMOTE_TEXT), encoding: "base64" });
    }
    return fulfillJson(route, 500, { message: `unrouted ${req.method()} ${path}` });
  });

  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });

  // Connect + target this project at octocat/paper, landing on the configured card.
  await chooseWorkspaceAction(page, "git-sync");
  await page.getByTestId("git-dest-github").click();
  await page.getByTestId("github-token-input").fill(TOKEN);
  await page.getByTestId("github-validate").click();
  await page.getByTestId("github-repo-name").fill("paper");
  await page.getByTestId("github-repo-save").click();
  await expect(page.getByTestId("git-dest-configured")).toBeVisible();

  const editor = page.locator('[data-testid="editor"] .cm-content');
  const source = () => editor.locator(".cm-line").allTextContents().then(lines => lines.join("\n"));
  const original = await source();
  expect(original).not.toContain("Hello from GitHub");
  // Fetch → the candidate routes through the Accept-gated compare overlay (the
  // git panel closes, the compare opens). Nothing has mutated the project yet.
  await page.getByTestId("git-sync-fetch").click();
  const compare = page.getByTestId("version-compare");
  await expect(compare).toBeVisible({ timeout: 30_000 });
  await expect(compare).toContainText("GitHub"); // the otherLabel for a github fetch
  await expect(page.getByTestId("vcompare-file").filter({ hasText: REMOTE_FILE }).first()).toBeVisible();

  expect(await source()).toBe(original);
  await page.getByTestId("git-fetch-discard").click();
  await expect(compare).toHaveCount(0);
  await expect(page.getByTestId("git-sync-fetch")).toBeFocused();
  await page.reload();
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await expect.poll(source).toBe(original);
  await chooseWorkspaceAction(page, "git-sync");
  await page.getByTestId("git-sync-fetch").click();
  await expect(compare).toBeVisible();
  // Accept: "Import these changes" applies the remote tree as an explicit edit.
  await page.getByTestId("git-fetch-import").click();
  await expect(compare).toHaveCount(0);
  await expect.poll(source).toBe(REMOTE_TEXT);
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state","saved");
  await page.reload();
  await expect.poll(source, {timeout:60_000}).toBe(REMOTE_TEXT);

  // The PAT never reaches the DOM at any point in the round-trip.
  expect(await page.content()).not.toContain(TOKEN);
});

test("bad token: inline connect surfaces the typed error and the PAT never reaches the DOM", async ({
  page,
}) => {
  await page.route(`${API}/**`, async (route) => {
    if (handlePreflight(route)) return;
    const req = route.request();
    if (req.method() === "GET" && new URL(req.url()).pathname === "/user") {
      return fulfillJson(route, 401, { message: "Bad credentials" });
    }
    return fulfillJson(route, 500, { message: "unrouted" });
  });

  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await chooseWorkspaceAction(page, "git-sync");
  await page.getByTestId("git-dest-github").click();
  await page.getByTestId("github-token-input").fill(TOKEN);
  await page.getByTestId("github-validate").click();

  const status = page.getByTestId("github-status");
  await expect(status).toHaveAttribute("data-ok", "false");
  await expect(status).toContainText("401");
  await expect(status).toContainText(/Bad credentials/);

  // Still not connected; the input was cleared; the token text exists NOWHERE.
  await expect(page.getByTestId("git-sync-github")).toHaveCount(0);
  await expect(page.getByTestId("github-token-input")).toHaveValue("");
  const content = await page.content();
  expect(content).not.toContain(TOKEN);
  // Not in any encoded form either (base64 of the raw and Bearer wire forms).
  expect(content).not.toContain(Buffer.from(TOKEN, "utf-8").toString("base64"));
  expect(content).not.toContain(Buffer.from(`Bearer ${TOKEN}`, "utf-8").toString("base64"));
});

test("a push review counts the changes, lists removals first and stops when nothing differs", async ({
  page,
}) => {
  await seedConnection(page);
  // A small GitHub: one branch, content-addressed by an increasing number.
  const blobs = new Map([["b0", "gone soon"]]);
  let tree = [{ path: "z-old.typ", mode: "100644", type: "blob", sha: "b0" }];
  let publish: "refuse" | "drop" | "accept" = "refuse";
  let next = 1;
  await page.route(`${API}/**`, async (route) => {
    if (handlePreflight(route)) return;
    const path = new URL(route.request().url()).pathname.replace("/repos/octocat/paper/git/", "");
    const [kind, sha] = path.split("/");
    if (route.request().method() === "GET") {
      if (kind === "ref") return fulfillJson(route, 200, { object: { sha: "tip" } });
      if (kind === "commits") return fulfillJson(route, 200, { tree: { sha: "tree" } });
      if (kind === "trees")
        return fulfillJson(route, 200, {
          tree: tree.map((e) => ({ ...e, size: Buffer.byteLength(blobs.get(e.sha)!) })),
        });
      return fulfillJson(route, 200, {
        encoding: "base64",
        content: Buffer.from(blobs.get(sha!)!).toString("base64"),
      });
    }
    const body = route.request().postDataJSON() as {
      content: string;
      tree: ((typeof tree)[number] & { content?: string })[];
    };
    if (kind === "blobs") {
      blobs.set(`b${next}`, body.content);
      return fulfillJson(route, 201, { sha: `b${next++}` });
    }
    if (kind === "refs") {
      if (publish === "refuse") return fulfillJson(route, 401, { message: "Bad credentials" });
      if (publish === "drop") return route.abort("connectionreset");
      tree = pending;
    }
    if (kind === "trees")
      pending = body.tree.map(({ content, ...entry }) => {
        if (content === undefined) return entry;
        blobs.set(`b${next}`, content);
        return { ...entry, sha: `b${next++}` };
      });
    return fulfillJson(route, 200, { sha: kind });
  });
  let pending = tree;

  await gotoEditor(page, { id: "push-review" });
  await page.evaluate(() => {
    localStorage.setItem("galley.sync-destination.v1.push-review", "github");
    localStorage.setItem(
      "galley.github-repo.v1.push-review",
      JSON.stringify({ owner: "octocat", name: "paper", branch: "main" }),
    );
  });
  await chooseWorkspaceAction(page, "git-sync");
  const status = page.getByTestId("git-sync-status");
  const review = page.getByTestId("git-push-review");
  await page.getByTestId("git-sync-push").click();
  await expect(page.getByTestId("git-push-counts")).toHaveText(
    /^0 modified, \d+ added, 1 removed, 0 unchanged$/,
  );
  await expect(review.getByRole("listitem").first()).toHaveText("removed z-old.typ");

  // A refusal is certain. Only a lost answer leaves the branch in doubt.
  await page.getByTestId("git-push-confirm").click();
  await expect(status).toHaveAttribute("data-ok", "false");
  await expect(status).not.toContainText("unconfirmed");
  publish = "drop";
  await page.getByTestId("git-sync-push").click();
  await page.getByTestId("git-push-confirm").click();
  await expect(status).toContainText("Publication unconfirmed");

  publish = "accept";
  await page.getByTestId("git-sync-push").click();
  await page.getByTestId("git-push-confirm").click();
  await expect(status).toContainText("Pushed");
  await page.getByTestId("git-sync-push").click();
  await expect(status).toHaveText("The branch already matches this project. Nothing to push.");
  await expect(review).toHaveCount(0);
});

test("the destination cannot change while a review is loading", async ({ page }) => {
  await seedConnection(page);
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`${API}/**`, async (route) => {
    if (handlePreflight(route)) return;
    await held;
    return fulfillMissingBranch(route);
  });
  await gotoEditor(page, { id: "busy-review" });
  await page.evaluate(() => {
    localStorage.setItem("galley.sync-destination.v1.busy-review", "github");
    localStorage.setItem(
      "galley.github-repo.v1.busy-review",
      JSON.stringify({ owner: "octocat", name: "paper", branch: "main" }),
    );
  });
  await chooseWorkspaceAction(page, "git-sync");
  await page.getByTestId("git-sync-push").click();
  await expect(page.getByTestId("git-dest-change")).toBeDisabled();
  // Closing the panel would abort the request.
  await page.keyboard.press("Escape");
  answer();
  await expect(page.getByTestId("git-push-review")).toBeVisible();
  await expect(page.getByTestId("git-dest-change")).toBeEnabled();
  // An Escape in the editor belongs to the editor; one in the panel closes it.
  await page.locator('[data-testid="editor"] .cm-content').click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("git-sync-panel")).toBeVisible();
  await page.getByTestId("git-dest-change").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("git-sync-panel")).toHaveCount(0);
});

test("a repository is created only under the connected account, on a valid branch", async ({ page }) => {
  await seedConnection(page);
  const created: string[] = [];
  await page.route(`${API}/**`, (route) => {
    if (handlePreflight(route)) return;
    created.push(route.request().url());
    return fulfillJson(route, 500, {});
  });
  await gotoEditor(page, { id: "create-owner" });
  await chooseWorkspaceAction(page, "git-sync");
  await page.getByTestId("git-dest-github").click();
  const owner = page.getByTestId("github-repo-owner");
  const create = page.getByTestId("github-repo-create");
  await page.getByTestId("github-repo-name").fill("new-paper");
  await owner.fill("my-org");
  await expect(create).toBeDisabled();
  await expect(page.getByTestId("github-owner-note")).toContainText("created under octocat");
  await owner.fill("OctoCat");
  await expect(page.getByTestId("github-owner-note")).toHaveCount(0);
  await page.getByTestId("github-repo-branch").fill("my branch");
  await create.click();
  await expect(page.getByTestId("git-sync-status")).toHaveText("That is not a valid branch name.");
  expect(created).toEqual([]);
});

test("a repository created on GitHub but not saved here is named in the error", async ({ page }) => {
  await seedConnection(page);
  await page.route(`${API}/**`, (route) => {
    if (handlePreflight(route)) return;
    return fulfillJson(route, 201, { name: "new-paper", owner: { login: "octo-org" }, default_branch: "main" });
  });
  await gotoEditor(page, { id: "created-unsaved" });
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith("galley.github-repo.")) throw new Error("quota");
      setItem.call(this, key, value);
    };
  });
  await chooseWorkspaceAction(page, "git-sync");
  await page.getByTestId("git-dest-github").click();
  await page.getByTestId("github-repo-name").fill("new-paper");
  await page.getByTestId("github-repo-create").click();
  const status = page.getByTestId("git-sync-status");
  await expect(status).toHaveAttribute("data-ok", "false");
  await expect(status).toContainText("Created octo-org/new-paper on GitHub, but it could not be saved here.");
  await expect(page.getByTestId("github-repo-owner")).toHaveValue("octo-org");
});
