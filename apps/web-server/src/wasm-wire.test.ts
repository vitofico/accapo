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
