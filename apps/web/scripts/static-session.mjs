import { chromium, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

// Serve only the selected static tree. Route every browser request in memory so
// the previous build cannot fall back to a live provider, relay or public CDN.
export async function staticSession(root, prefix, exercise) {
  const origin = "http://127.0.0.1:4197";
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      baseURL: origin,
      serviceWorkers: "block",
    });
    const errors = [],
      outside = [];
    const select = (path) => {
      root = resolve(path);
    };
    select(root);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || !url.pathname.startsWith(prefix)) {
        outside.push(url.pathname);
        return route.abort();
      }
      const path = resolve(
        root,
        decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html",
      );
      if (!path.startsWith(root + sep)) return route.abort();
      try {
        const bytes = await readFile(path);
        const ext = path.split(".").at(-1);
        const contentType =
          {
            html: "text/html; charset=utf-8",
            js: "text/javascript",
            mjs: "text/javascript",
            css: "text/css",
            svg: "image/svg+xml",
            wasm: "application/wasm",
            json: "application/json",
            webmanifest: "application/manifest+json",
            webp: "image/webp",
            png: "image/png",
            ttf: "font/ttf",
            otf: "font/otf",
          }[ext] ?? "application/octet-stream";
        return route.fulfill({ body: bytes, contentType });
      } catch {
        if (route.request().isNavigationRequest()) {
          const fallback = prefix === "/" ? "index.html" : "404.html";
          return route.fulfill({
            path: resolve(root, fallback),
            status: prefix === "/" ? 200 : 404,
            contentType: "text/html; charset=utf-8",
          });
        }
        return route.fulfill({ status: 404 });
      }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("websocket", (socket) =>
      outside.push(new URL(socket.url()).pathname),
    );
    await page.addInitScript((expectedOrigin) => {
      if (location.origin !== expectedOrigin) return;
      localStorage.setItem("galley.onboarding.coachOverlay.v1", "dismissed");
      localStorage.setItem("galley.einstein.seeded", "1");
    }, origin);
    const editor = page.locator('[data-testid="editor"] .cm-content');
    const saved = () =>
      expect(page.getByTestId("save-state")).toHaveAttribute(
        "data-state",
        "saved",
        { timeout: 30_000 },
      );
    const edit = async (text) => {
      await editor.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText(text);
      await expect(editor).toContainText(text.split("\n")[0]);
      await saved();
    };
    const compiled = async () => {
      await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
        timeout: 60_000,
      });
      await expect(
        page.locator('[data-testid="preview"] svg path').first(),
      ).toBeAttached({ timeout: 60_000 });
    };
    await exercise({ page, select, editor, edit, compiled, saved });
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
  } finally {
    await browser.close();
  }
}
