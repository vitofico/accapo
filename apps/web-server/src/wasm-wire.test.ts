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
