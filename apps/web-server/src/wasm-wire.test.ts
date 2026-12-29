import { it, expect } from "vitest";
import { gzipSync, gunzipSync } from "node:zlib";
import { createWebServerApp } from "./index.js";
it("serves negotiated WASM bytes with distinct validators, HEAD and revalidation", async () => {
  const raw = Buffer.from("typst".repeat(300));
  const compressed = gzipSync(raw);
  const app = createWebServerApp({
    files: { read: async (path) => (path.endsWith(".gz") ? compressed : raw) },
  });
  for (const name of ["renderer", "web_compiler"]) {
    const path = "/typst_ts_" + name + "_bg.wasm";
    const headers = { "accept-encoding": "br, gzip" };
    const identity = await app.request(path, {
      headers: { "accept-encoding": "gzip;q=0, *" },
    });
    expect(Buffer.from(await identity.arrayBuffer())).toEqual(raw);
    const compressed = await app.request(path, { headers });
    expect(compressed.headers.get("content-encoding")).toBe("gzip");
    expect(compressed.headers.get("content-type")).toContain(
      "application/wasm",
    );
    expect(compressed.headers.get("vary")).toContain("Accept-Encoding");
    expect(gunzipSync(await compressed.arrayBuffer())).toEqual(raw);
    const tag = compressed.headers.get("etag")!;
    expect(tag).not.toBe(identity.headers.get("etag"));
    expect(
      (
        await app.request(path, {
          headers: { ...headers, "if-none-match": tag },
        })
      ).status,
    ).toBe(304);
    const head = await app.request(path, { headers, method: "HEAD" });
    expect(head.headers.get("etag")).toBe(tag);
    expect(await head.text()).toBe("");
  }
});

it("serves the gzip copy of scripts, styles and fonts, and never of the page shell", async () => {
  const raw = Buffer.from("export const x = 1;".repeat(300));
  const app = createWebServerApp({
    files: {
      read: async (path) =>
        path === "assets/plain.js.gz" ? null : path.endsWith(".gz") ? gzipSync(raw) : raw,
    },
  });
  const get = (path: string, encoding = "gzip, br") =>
    app.request(path, { headers: { "accept-encoding": encoding } });
  for (const [path, type] of [
    ["/assets/index-abc.js", "javascript"],
    ["/assets/index-abc.css", "text/css"],
    ["/fonts/Text.otf", "font/otf"],
  ] as const) {
    const zipped = await get(path);
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    expect(zipped.headers.get("content-type")).toContain(type);
    expect(zipped.headers.get("vary")).toBe("Accept-Encoding");
    expect(gunzipSync(await zipped.arrayBuffer())).toEqual(raw);
    const identity = await get(path, "identity");
    expect(identity.headers.get("content-encoding")).toBeNull();
    expect(identity.headers.get("vary")).toBe("Accept-Encoding");
    expect(Buffer.from(await identity.arrayBuffer())).toEqual(raw);
  }
  // No copy on disk: the file itself, not an error.
  const plain = await get("/assets/plain.js");
  expect(plain.status).toBe(200);
  expect(plain.headers.get("content-encoding")).toBeNull();
  // index.html is rewritten per deployment, so a stale copy must never win.
  for (const path of ["/", "/index.html", "/library"])
    expect((await get(path)).headers.get("content-encoding")).toBeNull();
});

it("answers a revalidation of an unchanged file without reading it", async () => {
  const raw = Buffer.from("typst".repeat(300));
  let version = "1";
  const reads: string[] = [];
  const app = createWebServerApp({
    files: {
      version: async (path) => (path.endsWith(".gz") ? null : version),
      read: async (path) => {
        reads.push(path);
        return Buffer.from(raw.toString() + version);
      },
    },
  });
  const path = "/typst_ts_web_compiler_bg.wasm";
  const get = (tag?: string, method = "GET") =>
    app.request(path, { method, headers: tag ? { "if-none-match": tag } : {} });
  const tag = (await get()).headers.get("etag")!;
  expect(reads).toHaveLength(1);
  const unchanged = await get(tag);
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get("etag")).toBe(tag);
  expect((await get(undefined, "HEAD")).headers.get("content-length")).toBe(String(raw.length + 1));
  expect(reads).toHaveLength(1);
  // Someone without a copy still gets the bytes, under the same tag.
  const full = await get();
  expect(full.headers.get("etag")).toBe(tag);
  expect(await full.text()).toBe(raw + "1");
  // A replaced file is noticed at once.
  version = "2";
  const replaced = await get(tag);
  expect(replaced.status).toBe(200);
  expect(await replaced.text()).toBe(raw + "2");
});

it("lets the browser keep unchanged fonts, icons and the page shell", async () => {
  const site = (options: { syncUrl?: string; index?: string } = {}) =>
    createWebServerApp({
      ...(options.syncUrl ? { syncUrl: options.syncUrl } : {}),
      files: {
        read: async (path) =>
          path.endsWith(".gz")
            ? null
            : Buffer.from(path === "index.html" ? (options.index ?? "<head></head>") : path),
      },
    });
  const app = site({ syncUrl: "wss://one.test" });
  const pages = ["/", "/library", "/config.js"];
  for (const path of ["/fonts/NewCM10-Regular.otf", "/favicon.ico", ...pages]) {
    const first = await app.request(path);
    const tag = first.headers.get("etag")!;
    expect(tag, path).toMatch(/^"[a-f0-9]{64}"$/);
    const again = await app.request(path, { headers: { "if-none-match": `W/${tag}` } });
    expect(again.status, path).toBe(304);
    expect(await again.text()).toBe("");
    expect(again.headers.get("cache-control")).toBe(first.headers.get("cache-control"));
    expect(again.headers.get("content-security-policy")).toBeTruthy();
  }
  // The page is tagged as it is sent: a new build or a new configuration is new.
  const tagOf = async (from: ReturnType<typeof site>, path: string) =>
    (await from.request(path)).headers.get("etag");
  expect(await tagOf(site({ syncUrl: "wss://two.test" }), "/config.js")).not.toBe(
    await tagOf(app, "/config.js"),
  );
  expect(await tagOf(site(), "/")).not.toBe(await tagOf(app, "/"));
  expect(await tagOf(site({ index: "<head>2</head>" }), "/")).not.toBe(await tagOf(site(), "/"));
  // Hashed assets are never asked for again, so they need no tag.
  expect(await tagOf(app, "/assets/app-abc.js")).toBeNull();
});
