import { test, expect, type Page } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";
import { blockClipboard, seedProjects } from "./idb-helpers.js";

/**
 * M1 settings surface: configure a provider, see the honest privacy copy, and
 * "Test connection". Offline-deterministic: probing an unreachable endpoint
 * fails fast (maxRetries: 0) and surfaces an error.
 */
test("provider settings show privacy copy and probe failures", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("provider-settings")).toBeVisible();

  // Honest privacy copy is shown for the configured posture.
  await expect(page.getByTestId("provider-privacy")).toContainText(/document/i);

  // Point at an unreachable endpoint and test the connection.
  await page.getByTestId("provider-baseurl").fill("http://localhost:9/v1");
  await page.getByRole("button", { name: "Enter text model ID manually" }).click();
  await page.getByTestId("provider-model").fill("nope");
  await page.getByTestId("provider-test").click();
  await expect(page.getByTestId("provider-probe-result")).toContainText("✗", { timeout: 30_000 });
});

/**
 * #19.7 — the unified /settings surface: a lazy-loaded route on the 19.4
 * router holding every device-scoped preference (Appearance / Editor /
 * Compile / AI provider / Identity). Reachability invariant (R8): Mod-, and
 * ⌘K entries put every relocated control ≤2 interactions away; the rail-foot
 * "Aa" prefs dock is retired (its gear successor opens this page).
 */

/** Wait for the default project shell (the persistent-project chrome). */
async function expectProjectShell(page: Page) {
  await expect(page.getByTestId("open-library")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
}

test("direct-load /settings renders every section; Back returns home (Projects)", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "platform", { get: () => "Win32" }));
  await page.goto("/settings");
  await expect(page.getByRole("main", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
  expect(new URL(page.url()).pathname).toBe("/settings");
  await expect(page.getByTestId("settings-section-appearance").locator("kbd")).toHaveText("Ctrl+J");

  for (const section of ["appearance", "editor", "compile", "ai", "identity"]) {
    await expect(page.getByTestId(`settings-section-${section}`)).toBeVisible();
  }

  // Compile: the resolved server URL is shown read-only — this deployment
  // configures none, so the honest fail-closed copy shows.
  await expect(page.getByTestId("settings-compile-url")).toContainText("Not configured");
  await expect(page.getByTestId("compiler-mode-toggle")).toBeVisible();

  // Settings is generic (not document-scoped), so a direct-load with no origin
  // route Backs out to the home surface — the Projects page.
  await page.getByTestId("settings-back").click();
  await expect(page.getByTestId("library")).toBeVisible({ timeout: 30_000 });
  expect(new URL(page.url()).pathname).toBe("/");
});

test("Compile: the not-configured branch gives a self-hoster an actionable enable hint (BUG-1)", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // This deployment configures no compile URL, so the honest fail-closed copy shows…
  await expect(page.getByTestId("settings-compile-url")).toContainText("Not configured");

  // …alongside an ACTIONABLE hint naming the exact compose overlay + the URL.
  const hint = page.getByTestId("settings-compile-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("docker-compose.compile.yml");
  await expect(hint).toContainText("--profile");
  await expect(hint).toContainText("http://127.0.0.1:3001/compile");
});

test("What’s new is discoverable, remembers reads, and links to Appearance", async ({
  page,
}) => {
  const settingsUrl = "/settings?from=%2Fp%2Fexample";
  await page.goto(settingsUrl);
  await page.evaluate(() =>
    localStorage.setItem("galley.whatsNew.seenUpdate", "search-and-review-tools"),
  );
  await page.reload();
  const unread = page.getByRole("link", { name: "What’s new, unread updates" });
  await expect(unread).toBeVisible();
  await unread.press("Enter");
  const latest = page.getByRole("region", { name: "Latest" });
  await expect(latest.getByRole("heading", { name: "Choose models for writing and images" })).toBeVisible();
  await expect(latest.getByRole("listitem")).toHaveCount(3);
  await expect(latest).toContainText("Search by meaning");
  await expect(page.getByRole("region", {name: "Earlier"})).toContainText("Test a downloaded backup");
  await expect(page.getByRole("region", {name: "Earlier"})).toContainText("Preview CSV cells");
  await expect(page.getByRole("heading", { name: "What’s new" })).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Aegean comes to Appearance" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(settingsUrl);
  await expect(page.getByRole("link", { name: "What’s new", exact: true })).toBeFocused();
  await page.reload();
  await expect(unread).toHaveCount(0);

  await page.evaluate(() =>
    localStorage.setItem("galley.whatsNew.seenUpdate", "older-update"),
  );
  await page.reload();
  await expect(unread).toBeVisible();
  await unread.click();
  await page.reload();
  const palette = page.getByRole("article").filter({ hasText: "Aegean comes to Appearance" });
  await palette.getByRole("link", { name: "Open Appearance" }).click();
  await expect(page).toHaveURL(`${settingsUrl}#appearance`);
  const appearance = page.getByTestId("settings-section-appearance");
  await expect(appearance).toBeInViewport();
  await expect(appearance).toBeFocused();
});

test("Mod-, opens /settings from the editor; browser back returns", async ({ page }) => {
  await gotoEditor(page);
  await expectProjectShell(page);

  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings-page")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/settings");

  await page.goBack();
  await expectProjectShell(page);
  expect(new URL(page.url()).pathname).toBe("/p/e2e");
});

test("Settings opened from a project returns to THAT project, not home (H6)", async ({
  page,
}) => {
  // Boot a specific project route (not the default home shell).
  await page.goto("/p/e2e-h6-return");
  await expectProjectShell(page);
  expect(new URL(page.url()).pathname).toBe("/p/e2e-h6-return");

  // Open settings — the origin route is threaded as `?from=`.
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings-page")).toBeVisible();
  const settingsUrl = new URL(page.url());
  expect(settingsUrl.pathname).toBe("/settings");
  expect(settingsUrl.searchParams.get("from")).toBe("/p/e2e-h6-return");

  // Back lands on the project we left, not on `/`.
  await page.getByTestId("settings-back").click();
  await expectProjectShell(page);
  expect(new URL(page.url()).pathname).toBe("/p/e2e-h6-return");
});

test("Appearance flips the theme from /settings and the choice persists into the editor", async ({
  page,
}) => {
  // Open settings FROM the editor (⌘,) so Back returns to that editor.
  await gotoEditor(page);
  await expectProjectShell(page);
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // Light is the default (absence of the attribute); choose dark.
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
  await page.getByTestId("settings-theme-dark").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("settings-theme-dark")).toHaveAttribute("aria-pressed", "true");

  // The persisted choice survives into the editor shell.
  await page.getByTestId("settings-back").click();
  await expectProjectShell(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("editor prefs reachable in ≤2 interactions (⌘K → Editor settings…) and apply on return", async ({
  page,
}) => {
  await gotoEditor(page);
  await expectProjectShell(page);

  // Interaction 1: ⌘K. Interaction 2: the per-section palette entry.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.getByTestId("command-palette-input").fill("editor settings");
  await page.locator('[data-command-id="settings-editor"]').click();

  // Deep-linked to the Editor section; the relocated prefs controls are here.
  await expect(page.getByTestId("settings-page")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#editor");
  await expect(page.getByTestId("editor-prefs")).toBeVisible();

  // Change the font size; it persists (same storage the editors read at mount).
  // A size can be typed digit by digit, and an emptied field keeps the old one.
  const fontSize = page.getByTestId("editor-prefs-font-size");
  await fontSize.clear();
  await fontSize.pressSequentially("14");
  await fontSize.blur();
  await expect(fontSize).toHaveValue("14");
  await fontSize.clear();
  await fontSize.blur();
  await expect(fontSize).toHaveValue("14");
  await fontSize.fill("99");
  await fontSize.press("Enter");
  await expect(fontSize).toHaveValue("32");
  await fontSize.fill("20");
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem("galley.editor.prefs.v1") ?? ""))
    .toContain("20");

  // Returning to the editor applies it (the editor reads prefs at mount).
  await page.goBack();
  await expectProjectShell(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.querySelector(".cm-editor");
        return el ? getComputedStyle(el).fontSize : null;
      }),
    )
    .toBe("20px");
});

test("a provider saved on /settings reaches the editor's agent panel (the headline gap)", async ({
  page,
}) => {
  // Open settings FROM the editor (⌘,) so Back returns to that editor's agent panel.
  await gotoEditor(page);
  await expectProjectShell(page);
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // The relocated ProviderSettings form, with its honest privacy copy.
  await expect(page.getByTestId("settings-provider-current")).toContainText("Demo");
  await expect(page.getByTestId("provider-settings")).toBeVisible();
  await expect(page.getByTestId("provider-privacy")).toContainText(/document/i);

  await page.getByTestId("provider-baseurl").fill("http://localhost:9/v1");
  await page.getByRole("button", { name: "Enter text model ID manually" }).click();
  await page.getByTestId("provider-model").fill("test-model");
  await page.getByTestId("provider-save").click();
  await expect(page.getByTestId("settings-provider-saved")).toBeVisible();
  await expect(page.getByTestId("settings-provider-current")).toContainText(
    "test-model",
  );

  // The default boot's agent panel now runs on the configured provider — no
  // ?single=1 detour required anymore.
  await page.getByTestId("settings-back").click();
  await expectProjectShell(page);
  await openAgentPanel(page);
  await expect(page.getByTestId("model-indicator")).toContainText("test-model");
  await expect(page.getByTestId("agent-provider-hint")).toHaveCount(0);

  // "Use Demo" clears it again, shared the same way.
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings-page")).toBeVisible();
  let question = "";
  page.once("dialog", (dialog) => {
    question = dialog.message();
    void dialog.dismiss();
  });
  await page.getByTestId("provider-use-demo").click();
  // This connection has no key, so the question must not claim one is removed.
  expect(question).toContain("with any API key, will be removed");
  await expect(page.getByTestId("settings-provider-current")).toContainText("test-model");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByTestId("provider-use-demo").click();
  await expect(page.getByTestId("settings-provider-current")).toContainText("Demo");
  // Nothing is saved now, so nothing is asked (no dialog opens).
  let asked = false;
  page.once("dialog", (dialog) => {
    asked = true;
    void dialog.dismiss();
  });
  await page.getByTestId("provider-use-demo").click();
  expect(asked).toBe(false);
});

test("AI provider: an OpenAI-compatible provider can opt into the Responses API", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.getByTestId("provider-settings")).toBeVisible({ timeout: 30_000 });

  // API and transport are available under the advanced disclosure.
  const advanced = page.getByText("Advanced connection settings", { exact: true });
  await expect(page.getByTestId("provider-mode")).toBeHidden();
  await advanced.click();
  const responses = page.getByTestId("provider-responses-api");
  await expect(responses).not.toBeChecked();
  await page.getByTestId("provider-kind").selectOption("anthropic");
  await expect(responses).toHaveCount(0);
  await page.getByTestId("provider-kind").selectOption("openai-compatible");

  await page.getByTestId("provider-mode").check();
  await page.getByTestId("provider-upstream").fill("router");
  await page.getByTestId("provider-model").fill("high");
  await responses.check();
  await page.getByTestId("provider-save").click();
  await expect(page.getByTestId("settings-provider-saved")).toBeVisible();

  const saved = JSON.parse(
    await page.evaluate(() => localStorage.getItem("galley.provider") ?? ""),
  ) as { responsesApi?: boolean; transport: { upstreamId?: string } };
  expect(saved.responsesApi).toBe(true);
  expect(saved.transport.upstreamId).toBe("router");

  // The saved choice comes back ticked.
  await page.reload();
  await expect(page.getByTestId("provider-responses-api")).toBeChecked();
});

test("AI provider: Ollama offers BOTH direct (local) and proxy (server/cluster) transports", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("provider-settings")).toBeVisible();

  // Choose the Ollama provider.
  await page.getByTestId("provider-kind").selectOption("ollama");

  // Ollama calls its endpoint directly by default. Proxy setup is advanced.
  const mode = page.getByTestId("provider-mode");
  await expect(mode).toBeHidden();
  await page.getByText("Advanced connection settings", { exact: true }).click();
  await expect(mode).not.toBeChecked();
  await expect(page.getByTestId("provider-mode-hint")).toContainText(/OLLAMA_ORIGINS/);
  await expect(page.getByTestId("provider-privacy")).toContainText(/device-local endpoint localhost:11434/i);
  await expect(page.getByTestId("provider-proxyurl")).toHaveCount(0);

  // Switch to proxy → the proxy URL + upstream fields appear, and the privacy
  // copy identifies the proxy without claiming who owns it.
  await mode.check();
  await page.getByTestId("provider-proxyurl").fill("https://galley.example/llm-token");
  await page.getByTestId("provider-upstream").fill("ollama");
  await expect(page.getByTestId("provider-privacy")).not.toContainText(/device-local endpoint localhost:11434/i);
  await expect(page.getByTestId("provider-privacy")).toContainText(/proxy.*configured model upstream/i);

  // Save it; proxy transport persists without a device-local claim.
  await page.getByTestId("provider-model").fill("gpt-oss:120b-cloud");
  await page.getByTestId("provider-save").click();
  await expect(page.getByTestId("settings-provider-saved")).toBeVisible();

  const persisted = await page.evaluate(() => localStorage.getItem("galley.provider") ?? "");
  const config = JSON.parse(persisted) as {
    kind: string;
    isLocal: boolean;
    transport: { mode: string; proxyUrl?: string; upstreamId?: string };
  };
  expect(config.kind).toBe("ollama");
  expect(config.isLocal).toBe(false);
  expect(config.transport.mode).toBe("proxy");
  expect(config.transport.upstreamId).toBe("ollama");
});

test("Identity: the display name persists and is honest about when it applies", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  await page.getByTestId("settings-display-name").fill("Ada Lovelace");
  await page.getByTestId("settings-display-name-save").click();
  await expect(page.getByTestId("settings-display-name-saved")).toContainText(
    /next time you join or share/i,
  );

  // Persisted into the local profile (the same record presence/attribution read).
  const profile = await page.evaluate(() => localStorage.getItem("galley.localProfile") ?? "");
  expect(profile).toContain("Ada Lovelace");

  // And the field reflects the stored value on a fresh load.
  await page.reload();
  const name = page.getByTestId("settings-display-name");
  await expect(name).toHaveValue("Ada Lovelace");
  await expect(name).toHaveAttribute("maxlength", "64");
  await page.getByTestId("settings-display-name-save").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(name).toBeFocused();
  await expect(name).toHaveCSS("outline-style", "solid");
  await expect(name).toHaveCSS("outline-width", "2px");

  // A browser that refuses to store the name must not say it is saved.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new Error("denied"); };
  });
  await name.fill("Grace Hopper");
  await page.getByTestId("settings-display-name-save").click();
  await expect(page.getByTestId("settings-display-name-unsaved")).toContainText("Could not save your name");
  await expect(page.getByTestId("settings-display-name-saved")).toHaveCount(0);
});

/**
 * B12 — Identity prefill from login. When auth is enabled and a session is
 * present, the boot AuthGate publishes the signed-in user before any shell
 * mounts, so the Identity field starts from the IdP display name (no local
 * profile yet). The user can still override it, and the override persists.
 *
 * Auth is driven through the REAL gate exactly like auth-gate.spec.ts:
 * `addInitScript` stands in for the web-server-injected runtime config and
 * `/auth/me` is answered by route interception (no IdP).
 */
test("Identity: prefills from the signed-in account when auth is on, and the override persists (B12)", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __GALLEY_CONFIG__?: { auth: boolean } }).__GALLEY_CONFIG__ = {
      auth: true,
    };
  });
  await page.route("**/auth/me", (route) =>
    route.fulfill({
      status: 200,
      json: { authenticated: true, userId: "oidc:e2e-user", display: "Test User" },
    }),
  );

  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });

  // No local profile yet → the field starts from the auth-provided display name…
  await expect(page.getByTestId("settings-display-name")).toHaveValue("Test User");
  // …and the honest copy explains the name can be overridden.
  await expect(page.getByTestId("settings-section-identity")).toContainText(/override/i);

  // The user overrides it; the override is saved to the local profile.
  await page.getByTestId("settings-display-name").fill("Grace Hopper");
  await page.getByTestId("settings-display-name-save").click();
  await expect(page.getByTestId("settings-display-name-saved")).toBeVisible();
  const profile = await page.evaluate(() => localStorage.getItem("galley.localProfile") ?? "");
  expect(profile).toContain("Grace Hopper");

  // The override (the locally saved name) wins over the auth display on reload.
  await page.reload();
  await expect(page.getByTestId("settings-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("settings-display-name")).toHaveValue("Grace Hopper");

  // Clearing it returns to the account name.
  await page.getByTestId("settings-display-name").fill("");
  await page.getByTestId("settings-display-name-save").click();
  await page.reload();
  await expect(page.getByTestId("settings-display-name")).toHaveValue("Test User");
});

test("settings is off the editor chrome: no rail gear/prefs dock; ⌘, opens it; the status popover deep-links #compile", async ({
  page,
}) => {
  await gotoEditor(page);
  await expectProjectShell(page);

  // The old prefs dock affordance is gone from the shell…
  await expect(page.getByTestId("editor-prefs-button")).toHaveCount(0);
  await expect(page.getByTestId("editor-prefs")).toHaveCount(0);

  // …and so is the rail settings gear — settings is not document-scoped. It is
  // reached via ⌘, (and the Projects page / account menu), never editor chrome.
  await expect(page.getByTestId("rail-settings")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings-page")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/settings");
  await page.goBack();
  await expectProjectShell(page);

  // The status chip keeps the LIVE toggle and gains the deep link to #compile.
  await page.getByTestId("status-chip").click();
  await expect(page.getByTestId("compiler-mode-toggle")).toBeVisible();
  await page.getByTestId("settings-compile-link").click();
  await expect(page.getByTestId("settings-page")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#compile");
  await expect(page.getByTestId("settings-section-compile")).toBeVisible();
});

test("provider presets remember custom fields and keep credentials with their provider", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.getByTestId("provider-baseurl")).toHaveValue(
    "https://api.openai.com/v1",
  );
  await expect(page.getByTestId("provider-text-model")).toHaveCount(0);
  await page.getByTestId("provider-baseurl").fill("https://custom.example/v1");
  await page.getByRole("button", { name: "Enter text model ID manually" }).click();
  await page.getByTestId("provider-model").fill("custom-model");
  await page.getByTestId("provider-apikey").fill("test-openai-key");

  await page.getByTestId("provider-kind").selectOption("anthropic");
  await expect(page.getByTestId("provider-baseurl")).toHaveValue(
    "https://api.anthropic.com/v1",
  );
  await expect(page.getByTestId("provider-apikey")).toHaveValue("");
  await expect(page.getByTestId("provider-text-model")).toHaveCount(0);
  await page.getByRole("button", { name: "Enter text model ID manually" }).click();
  await page.getByTestId("provider-model").fill("custom-claude");

  await page.getByTestId("provider-kind").selectOption("openai-compatible");
  await expect(page.getByTestId("provider-baseurl")).toHaveValue(
    "https://custom.example/v1",
  );
  await expect(page.getByTestId("provider-model")).toHaveValue("custom-model");
  await expect(page.getByTestId("provider-apikey")).toHaveValue(
    "test-openai-key",
  );
  await page.getByTestId("provider-kind").selectOption("anthropic");
  await expect(page.getByTestId("provider-model")).toHaveValue("custom-claude");
  await page.getByTestId("provider-model").fill("   ");
  await expect(page.getByTestId("provider-save")).toBeDisabled();
});

test("switching a saved cluster provider keeps the proxy and selects the new upstream", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "galley.provider",
      JSON.stringify({
        kind: "ollama",
        label: "ollama",
        baseUrl: "http://ollama.cluster/v1",
        model: "my-installed-model",
        isLocal: true,
        transport: {
          mode: "proxy",
          proxyUrl: "https://galley.example/llm-token",
          upstreamId: "ollama",
        },
      }),
    ),
  );
  await page.goto("/settings");
  await page.getByTestId("provider-kind").selectOption("anthropic");
  await expect(page.getByTestId("provider-mode")).toBeChecked();
  await expect(page.getByTestId("provider-proxyurl")).toHaveValue(
    "https://galley.example/llm-token",
  );
  await expect(page.getByTestId("provider-upstream")).toHaveValue("anthropic");
  await expect(page.getByTestId("provider-load-models")).toHaveCount(0);
  await page.getByTestId("provider-model").fill("my-anthropic-text-model");
  await page.getByTestId("provider-save").click();
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("galley.provider")!),
    ),
  ).toEqual({
    kind: "anthropic",
    label: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "my-anthropic-text-model",
    modelIdleTimeoutMs: 60_000,
    modelTimeoutMs: 300_000,
    isLocal: false,
    transport: {
      mode: "proxy",
      proxyUrl: "https://galley.example/llm-token",
      upstreamId: "anthropic",
    },
  });
});

test("available models come from the chosen endpoint and discovery failures allow manual entry", async ({
  page,
}) => {
  await page.route("https://models.example/v1/models", (route) =>
    route.fulfill({ json: { data: [{ id: "private-model" }] } }),
  );
  await page.goto("/settings");
  await page.getByTestId("provider-baseurl").fill("https://models.example/v1");
  await expect(page.getByTestId("provider-text-model")).toHaveCount(0);
  await page.getByTestId("provider-load-models").click();
  await expect(page.getByTestId("provider-model-status")).toContainText(
    "Connected",
  );
  await expect(page.getByTestId("provider-text-model")).toHaveValue("private-model");
  await page.route("https://models.example/v1/models", (route) =>
    route.fulfill({ status: 401, body: "" }),
  );
  await page.getByTestId("provider-load-models").click();
  await expect(page.getByTestId("provider-model-status")).toContainText(
    "The provider rejected the API key.",
  );
  await expect(page.getByTestId("provider-model")).toHaveValue("private-model");
  let answer: Parameters<Page["route"]>[1] = (route) => route.fulfill({ status: 500, body: "" });
  await page.route("https://models.example/v1/models", (route, request) => answer(route, request));
  const problems: [typeof answer, string][] = [
    [answer, "Could not load models. The provider answered with error 500."],
    [(route) => route.fulfill({ status: 404, body: "" }), "No model list at this address."],
    [(route) => route.fulfill({ json: { hello: 1 } }), "This address did not return a model list."],
    [(route) => route.abort(), "The browser could not reach this address."],
  ];
  for (const [response, message] of problems) {
    answer = response;
    await page.getByTestId("provider-load-models").click();
    await expect(page.getByTestId("provider-model-status")).toContainText(message);
  }
  await page.getByTestId("provider-kind").selectOption("anthropic");
  await expect(page.getByTestId("provider-model-status")).toHaveCount(0);
  await expect(page.getByTestId("provider-text-model")).toHaveCount(0);
});

test("editing a connection keeps the image model and saves pasted values without spaces", async ({ page }) => {
  await page.goto("/settings");
  await page.evaluate(() => localStorage.setItem("galley.provider", JSON.stringify({
    kind: "openai-compatible", label: "Example", baseUrl: "https://models.example/v1",
    model: "write", imageModel: "custom-image", isLocal: false,
    transport: { mode: "direct", apiKey: "old-key" },
  })));
  await page.reload();
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("galley.provider")!));
  const edited = page.getByRole("button", { name: "Discard connection edits" });
  await expect(edited).toHaveCount(0);
  await page.getByTestId("provider-apikey").fill("  new-key ");
  await page.getByTestId("provider-baseurl").fill("https://models.example/v2 ");
  await page.getByTestId("provider-save").click();
  expect(await saved()).toMatchObject({
    baseUrl: "https://models.example/v2",
    imageModel: "custom-image",
    transport: { mode: "direct", apiKey: "new-key" },
  });
  await expect(edited).toHaveCount(0);

  // A look at the proxy form and back does not lose it either.
  await page.getByText("Advanced connection settings", { exact: true }).click();
  const proxy = page.getByTestId("provider-mode");
  await proxy.check();
  for (const field of ["provider-model", "provider-proxyurl", "provider-upstream"]) {
    await expect(page.getByTestId(field)).toHaveAttribute("autocapitalize", "none");
    await expect(page.getByTestId(field)).toHaveAttribute("autocorrect", "off");
    await expect(page.getByTestId(field)).toHaveAttribute("spellcheck", "false");
  }
  await proxy.uncheck();
  await expect(page.getByTestId("provider-baseurl")).toHaveAttribute("autocapitalize", "none");
  await expect(page.getByTestId("provider-baseurl")).toHaveAttribute("inputmode", "url");
  await page.getByTestId("provider-apikey").fill("   ");
  await page.getByTestId("provider-save").click();
  expect(await saved()).toMatchObject({ imageModel: "custom-image", transport: { mode: "direct" } });
  expect((await saved()).transport).not.toHaveProperty("apiKey");

  await proxy.check();
  await page.getByTestId("provider-proxyurl").fill(" https://proxy.example ");
  await page.getByTestId("provider-upstream").fill(" openai ");
  await page.getByTestId("provider-save").click();
  expect((await saved()).transport).toEqual({
    mode: "proxy", proxyUrl: "https://proxy.example", upstreamId: "openai",
  });
  await expect(edited).toHaveCount(0);
});

test("Agent Access: a blocked clipboard reveals the pairing command, and granted projects come first", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByTestId("agent-access-enable")).toBeVisible({ timeout: 30_000 });
  await seedProjects(page, [
    { id: "zeta", name: "Zeta" },
    { id: "beta", name: "Beta" },
    { id: "alpha", name: "Alpha" },
  ]);
  await page.getByTestId("agent-access-enable").click();
  const pairing = page.getByTestId("agent-access-pairing");
  await expect(pairing).toHaveAttribute("type", "password");
  await blockClipboard(page);
  await page.getByTestId("agent-access-copy").click();
  await expect(pairing).toHaveAttribute("type", "text");
  await expect(pairing).toBeFocused();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(await pairing.inputValue());
  await expect(page.getByTestId("agent-access-copy")).toHaveText("Copy manually");

  const names = () =>
    page.getByTestId("agent-content-projects").getByLabel("Project name").evaluateAll((fields) =>
      fields.map((field) => (field as HTMLInputElement).value));
  await expect.poll(names).toEqual(["Alpha", "Beta", "Zeta"]);
  await page.getByRole("button", { name: "Allow file access until revoked for Zeta" }).click();
  await expect(page.getByTestId("agent-content-granted")).toBeVisible();
  expect(await names()).toEqual(["Alpha", "Beta", "Zeta"]);
  await page.reload();
  await expect.poll(names).toEqual(["Zeta", "Alpha", "Beta"]);
});

test("a model-list response from a previous provider is discarded", async ({ page }) => {
  let release!: () => void;
  const responseReady = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route("https://slow.example/v1/models", async route => {
    requested = true;
    await responseReady;
    await route.fulfill({ json: { data: [{ id: "stale-model" }] } });
  });
  await page.goto("/settings");
  await page.getByTestId("provider-baseurl").fill("https://slow.example/v1");
  await page.getByTestId("provider-load-models").click();
  await expect.poll(() => requested).toBe(true);
  await page.getByTestId("provider-kind").selectOption("anthropic");
  const response = page.waitForResponse("https://slow.example/v1/models");
  release();
  await response;
  await expect(page.getByTestId("provider-text-model")).toHaveCount(0);
  await expect(page.getByTestId("provider-model-status")).toHaveCount(0);
});


test("the model indicator uses the actual model even when a saved provider label is stale", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("galley.provider", JSON.stringify({
    kind: "anthropic", label: "ollama", baseUrl: "https://api.anthropic.com/v1", model: "claude-haiku-5-5", isLocal: false,
    transport: { mode: "proxy", proxyUrl: "https://galley.example/llm-token", upstreamId: "anthropic" },
  })));
  await page.goto("/p/model-label");
  await openAgentPanel(page);
  await expect(page.getByTestId("model-indicator")).toHaveText("Model: Claude Haiku 5.5");
  await page.goto("/settings");
  await expect(page.getByTestId("settings-provider-current")).toHaveText("Claude Haiku 5.5");
});

test("provider disclosure follows the transport and hides URL secrets", async ({ page }) => {
  await page.goto("/settings");
  await page.getByTestId("provider-kind").selectOption("ollama");
  const disclosure = page.getByTestId("provider-privacy");
  await page.getByTestId("provider-baseurl").fill("http://192.168.1.8:11434/v1");
  await expect(disclosure).toContainText("LAN endpoint 192.168.1.8:11434");
  await page.getByTestId("provider-baseurl").fill("https://user:password@models.example/private-path?token=secret#fragment");
  await expect(disclosure).toContainText("remote endpoint models.example");
  await expect(disclosure).not.toContainText(/user|password|private-path|secret|fragment/);
  await page.getByText("Advanced connection settings", { exact: true }).click();
  await page.getByTestId("provider-mode").check();
  await page.getByTestId("provider-proxyurl").fill("https://user:password@proxy.example/private-path?token=secret");
  await expect(disclosure).toContainText("proxy proxy.example");
  await expect(disclosure).not.toContainText(/models.example|password|private-path|secret|infrastructure you control/);
  await page.getByTestId("provider-proxyurl").fill("invalid endpoint");
  await expect(disclosure).toContainText("could not be identified");
});

test("a temporary AI connection stays off disk and expires on reload",async({page})=>{
  await page.goto("/settings");
  await page.getByTestId("provider-remember").uncheck();
  await page.getByRole("button", { name: "Enter text model ID manually" }).click();
  await page.getByTestId("provider-model").fill("temporary-example");
  await page.getByTestId("provider-save").click();
  await expect(page.getByTestId("settings-provider-saved")).toContainText("until reload");
  await expect(page.getByTestId("settings-provider-current")).toContainText("temporary-example");
  expect(await page.evaluate(()=>localStorage.getItem("galley.provider"))).toBeNull();
  await page.reload();
  await expect(page.getByTestId("settings-provider-current")).toContainText("Demo");
});
