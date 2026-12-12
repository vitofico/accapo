import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachBrowserFiles, verifyRuntime } from "./runtime-inventory.mjs";

it("binds browser bytes to the tested runtime, preserves retries and rejects altered evidence", () => {
  const dist = mkdtempSync(join(tmpdir(), "accapo-runtime-"));
  try {
    const image = "ghcr.io/test/image@sha256:" + "1".repeat(64);
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const source = {
      bomFormat: "CycloneDX",
      metadata: {},
      components: [{ type: "library", name: "runtime" }],
    };
    expect(() => attachBrowserFiles({}, image, dist)).toThrow(/inventory/);
    expect(() => attachBrowserFiles(source, image, dist)).toThrow(/bundle/);
    writeFileSync(join(dist, "index.html"), "html");
    writeFileSync(join(dist, "compiler.wasm"), "wasm");
    const doc = attachBrowserFiles(source, image, dist);
    expect(doc.components).toContainEqual({
      type: "file",
      name: "apps/web/dist/compiler.wasm",
      hashes: [{ alg: "SHA-256", content: hash("wasm") }],
    });
    const bytes = Buffer.from(JSON.stringify(doc));
    const manifest = {
      image,
      inventory: { file: "runtime.cdx.json", sha256: hash(bytes) },
    };
    verifyRuntime(bytes, manifest);
    verifyRuntime(bytes, manifest);
    expect(() =>
      verifyRuntime(Buffer.concat([bytes, Buffer.from(" ")]), manifest),
    ).toThrow(/checksum/);
    expect(() =>
      verifyRuntime(bytes, { ...manifest, image: image.replace("1", "2") }),
    ).toThrow(/image/);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
