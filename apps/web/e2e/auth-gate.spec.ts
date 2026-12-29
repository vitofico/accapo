import { test, expect, type Page } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/**
 * 14-E auth activation — the SPA boot gate, end-to-end in a real browser.
 *
 * `addInitScript` stands in for the web-server-injected /config.js (`vite
 * preview` has no web-server — exactly the runtime-config.spec.ts pattern), and
 * /auth/me is answered by route interception, so the spec drives the REAL gate
 * against both session outcomes without an IdP:
 *   (a) no session  → the full-screen sign-in card, and Sign in navigates to
 *       /auth/login carrying the current location as returnTo;
 *   (b) a session   → the app renders normally with the account chip; Sign out
 *       POSTs /auth/logout and the reload lands back on the sign-in card;
 *   (c) no flag     → the gate never mounts: a default run shows neither the
 *       checking surface nor the sign-in card (byte-for-byte today's boot).
 */

const ME = {
  authenticated: true,
  userId: "oidc:e2e-user",
  display: "Ada Lovelace",
};

async function enableAuth(page: Page) {
  await page.addInitScript(() => {
    (
      window as unknown as { __GALLEY_CONFIG__?: { auth: boolean } }
    ).__GALLEY_CONFIG__ = {
      auth: true,
    };
  });
}

test("auth on, no session: the sign-in screen renders and routes to /auth/login", async ({
  page,
}) => {
  await enableAuth(page);
  await page.route("**/auth/me", (route) =>
    route.fulfill({ status: 401, json: { authenticated: false } }),
  );
  // Capture the login navigation instead of letting it 200 into the SPA shell.
  const loginRequests: string[] = [];
  await page.route("**/auth/login**", (route) => {
    loginRequests.push(route.request().url());
    return route.fulfill({ status: 200, body: "idp stand-in" });
  });

  await gotoEditor(page);
  await expect(page.getByTestId("auth-signin")).toBeVisible();
  // The app shell never mounted behind the gate.
  await expect(page.getByTestId("editor")).toHaveCount(0);

  await page.getByTestId("auth-signin-button").click();
  await expect.poll(() => loginRequests.length).toBeGreaterThan(0);
  expect(loginRequests[0]).toContain(
    `/auth/login?returnTo=${encodeURIComponent("/")}`,
  );
});

test("auth on, session present: the app renders with the account chip; sign-out returns to the gate", async ({
  page,
}) => {
  await enableAuth(page);
  let loggedOut = false;
  await page.route("**/auth/me", (route) =>
    loggedOut
      ? route.fulfill({ status: 401, json: { authenticated: false } })
      : route.fulfill({ status: 200, json: ME }),
  );
  await page.route("**/auth/logout", (route) => {
    loggedOut = true;
    return route.fulfill({ status: 204 });
  });

  await gotoEditor(page);
  // The gate let the real app through.
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("auth-signin")).toHaveCount(0);

  // The account chip shows the display name from /auth/me.
  const chip = page.getByTestId("account-chip");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("Ada Lovelace");

  // Sign out: popover → POST /auth/logout → reload lands on the sign-in card.
  await chip.click();
  await expect(page.getByTestId("account-popover")).toBeVisible();
  await page.getByTestId("auth-signout").click();
  await expect(page.getByTestId("auth-signin")).toBeVisible({
    timeout: 30_000,
  });
});

test("auth on: the /settings page carries the same account chip + popover (no self-referential Settings entry)", async ({
  page,
}) => {
  await enableAuth(page);
  await page.route("**/auth/me", (route) =>
    route.fulfill({ status: 200, json: ME }),
  );

  await page.goto("/settings");
  await expect(page.getByTestId("settings-page")).toBeVisible({
    timeout: 60_000,
  });

  // The same chip as the editor / Projects header, showing the display name.
  const chip = page.getByTestId("account-chip");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("Ada Lovelace");

  // The popover opens with identity + Sign out — but NOT the "Settings" entry,
  // since you are already on the settings page.
  await chip.click();
  await expect(page.getByTestId("account-popover")).toBeVisible();
  await expect(page.getByTestId("auth-signout")).toBeVisible();
  await expect(page.getByTestId("account-settings")).toHaveCount(0);
});

test("auth on: the device data link opens Identity without a reload and Back returns", async ({
  page,
}) => {
  await enableAuth(page);
  await page.route("**/auth/me", (route) =>
    route.fulfill({ status: 200, json: ME }),
  );
  await gotoEditor(page, { id: "device-data-link" });
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => Object.assign(window, { samePage: true }));

  const openLink = async () => {
    await page.getByTestId("account-chip").click();
    return page.getByTestId("account-popover").getByRole("link");
  };
  // A modified click stays the browser's: it opens a new tab, this page stays.
  const opened = page.context().waitForEvent("page");
  await (await openLink()).click({ modifiers: ["ControlOrMeta"] });
  await (await opened).close();
  await expect(page.getByTestId("editor")).toBeVisible();
  await page.getByTestId("account-popover").getByRole("link").click();

  const identity = page.locator("#identity");
  await expect(identity).toBeFocused();
  await expect(page).toHaveURL(/\/settings\?from=%2Fp%2Fdevice-data-link#identity$/);

  // On the settings page itself the link still moves to the section.
  await page.locator("#compile").evaluate((el) => {
    el.tabIndex = -1;
    el.focus();
  });
  await (await openLink()).click();
  await expect(identity).toBeFocused();
  await page.getByTestId("settings-back").click();
  await expect(page).toHaveURL(/\/p\/device-data-link$/);
  expect(await page.evaluate(() => "samePage" in window)).toBe(true);
});

test("auth on: a failed session check is repeated when the connection returns", async ({
  page,
}) => {
  await enableAuth(page);
  let checks = 0;
  await page.route("**/auth/me", (route) =>
    ++checks === 1
      ? route.abort("internetdisconnected")
      : route.fulfill({ status: 200, json: ME }),
  );
  await gotoEditor(page);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 60_000 });

  // The listener goes with the screen: a later reconnection checks nothing.
  const settled = checks;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByTestId("editor")).toBeVisible();
  expect(checks).toBe(settled);
});

test("no flag: a default run never shows the gate", async ({ page }) => {
  await gotoEditor(page);
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("auth-checking")).toHaveCount(0);
  await expect(page.getByTestId("auth-signin")).toHaveCount(0);
  await expect(page.getByTestId("account-chip")).toHaveCount(0);
});

test("offline sign-out reports failure, preserves device data and can be retried", async ({
  page,
}) => {
  await enableAuth(page);
  let loggedOut = false;
  await page.route("**/auth/me", (route) =>
    loggedOut
      ? route.fulfill({ status: 401, json: { authenticated: false } })
      : route.fulfill({ json: ME }),
  );
  await page.route("**/auth/logout", (route) =>
    route.abort("internetdisconnected"),
  );
  await gotoEditor(page);
  await page.evaluate(() => localStorage.setItem("e2e-kept-draft", "unsynced"));
  await page.getByTestId("account-chip").click();
  await page.getByTestId("auth-signout").click();
  await expect(page.getByTestId("signout-error")).toContainText("offline");
  await expect(page.getByTestId("auth-signout")).toBeEnabled();
  expect(
    await page.evaluate(() => localStorage.getItem("e2e-kept-draft")),
  ).toBe("unsynced");
  await page.unroute("**/auth/logout");
  await page.route("**/auth/logout", (route) => {
    loggedOut = true;
    return route.fulfill({ status: 204 });
  });
  await page.getByTestId("auth-signout").click();
  await expect(page.getByTestId("auth-signin")).toContainText(
    "Sign-out confirmed",
  );
  expect(
    await page.evaluate(() => localStorage.getItem("e2e-kept-draft")),
  ).toBe("unsynced");
});

test("a refused share says why, gives no link and can be started again", async ({ page }) => {
  await enableAuth(page);
  await page.route("**/auth/me", (route) => route.fulfill({ json: ME }));
  let registrations = 0;
  await page.route("**/auth/capability-rooms", (route) => {
    registrations += 1;
    return route.fulfill({ status: 401, json: { ok: false, code: "unauthenticated" } });
  });
  await gotoEditor(page, { id: "refused-share" });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, { timeout: 60_000 });
  await page.getByTestId("share-button").click();
  for (const attempt of [1, 2]) {
    await page.getByTestId("start-share").click();
    await expect.poll(() => registrations).toBe(attempt);
    await expect(page.getByTestId("share-error")).toContainText("You're not signed in");
    await expect(page.getByTestId("start-share")).toBeEnabled();
  }
  await expect(page.getByTestId("share-link")).toHaveCount(0);
});
