import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/**
 * Roadmap #3 slice 7: with `?serverCompile=1`, the browser compiles against the
 * `apps/compile` HTTP service (a `RemoteCompilerClient`) instead of the Web
 * Worker — proving the remote seam end-to-end through a real browser, real service,
 * and real WASM (in Node). Same preview/diagnostic behavior as the worker path.
 */
test("compiles the sample and locates an error via the remote compile service", async ({
  page,
}) => {
  await gotoEditor(page, {
    query: "serverCompile=1&compileUrl=http://localhost:3001/compile",
  });
  // Let the browser compiler finish booting before starting the isolated
  // server worker. These are separate compilers contending for the test CPU.
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });

  await page.getByTestId("status-chip").click();
  const remoteRequest = page.waitForResponse(
    (response) =>
      response.url() === "http://localhost:3001/compile" &&
      response.request().method() === "POST",
  );
  await page.getByTestId("compiler-mode-server").click();
  expect((await remoteRequest).status()).toBe(200);
  await page.getByTestId("status-chip").click();

  // The remote service compiles the sample → the status shows a page count.
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });

  // The sample renders to an SVG returned by the service.
  await expect(
    page.locator('[data-testid="preview"] svg').first(),
  ).toBeVisible();

  // A syntax error round-trips through the service into a located diagnostic.
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("= Title\n#let x =");

  await expect(page.getByTestId("status")).toContainText(/error/i, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("diagnostics")).toContainText(/error/i);
});

test("a failed remote preview surfaces an error instead of cached success", async ({
  page,
}) => {
  let fail = false;
  await page.route("http://localhost:3001/compile", async (route) => {
    if (fail)
      await route.fulfill({
        status: 413,
        contentType: "application/json",
        body: '{"error":"request too large"}',
      });
    else await route.continue();
  });
  await gotoEditor(page, {
    query: "serverCompile=1&compileUrl=http://localhost:3001/compile",
  });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await page.getByTestId("status-chip").click();
  const remoteRequest = page.waitForResponse(
    (response) =>
      response.url() === "http://localhost:3001/compile" &&
      response.request().method() === "POST",
  );
  await page.getByTestId("compiler-mode-server").click();
  expect((await remoteRequest).status()).toBe(200);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/);
  await page.getByTestId("status-chip").click();
  fail = true;
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("= Changed CV");
  await expect(page.getByTestId("status")).toContainText(/error/i, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("diagnostics")).toContainText("The project is too large for the compile server.");
});

test("server capacity retry is visible and completes without another edit", async ({
  page,
}) => {
  await gotoEditor(page, {
    id: "remote-capacity-retry",
    query: "serverCompile=1&compileUrl=http://localhost:3001/compile",
  });
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  let requests = 0;
  await page.route("http://localhost:3001/compile", async (route) => {
    // The capabilities GET is separate from the compilation and its retry.
    if (route.request().method() !== "POST") return route.continue();
    requests++;
    if (requests === 1)
      await route.fulfill({
        status: 503,
        headers: { "Retry-After": "2", "Access-Control-Expose-Headers": "Retry-After" },
        contentType: "application/json",
        body: '{"error":"server busy"}',
      });
    else await route.continue();
  });
  await page.getByTestId("status-chip").click();
  await page.getByTestId("compiler-mode-server").click();
  await page.getByTestId("status-chip").click();
  await expect(page.getByTestId("workspace-compile-cue")).toContainText(
    "Server busy — retrying",
  );
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  expect(requests).toBe(2);
});
