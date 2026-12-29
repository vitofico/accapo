import { expect, it } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createHash } from "node:crypto";
import {
  inventory,
  noticesHtml,
  stageAssets,
} from "../apps/web/scripts/font-staging.mjs";
import { buildAll } from "../apps/web/e2e/fixtures/registry/build-packages.mjs";
import { inspectReference } from "./registry-read.mjs";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const tmp = () => mkdtempSync(join(tmpdir(), "accapo-delivery-"));
const read = (path) => readFileSync(path, "utf8");
const revision = "a".repeat(40);
const digest = "ghcr.io/test/image@sha256:" + "b".repeat(64);

it("verifies and repairs only stale managed faces, then works offline", async () => {
  const parent = tmp();
  try {
    const out = join(parent, "public");
    const dir = join(out, "fonts");
    mkdirSync(dir, { recursive: true });
    for (const face of inventory)
      cpSync("apps/web/public/fonts/" + face.file, join(dir, face.file));
    const calls = [];
    const fetch = async (url) => {
      const row = inventory.find((face) => face.source === url);
      calls.push(row.file);
      const original = readFileSync("apps/web/public/fonts/" + row.file);
      if (row.alias) {
        for (const name of [
          "New Computer Modern",
          Buffer.from("New Computer Modern", "utf16le").swap16(),
        ]) {
          const start = original.indexOf(name);
          if (start >= 0) {
            const source =
              typeof name === "string"
                ? Buffer.from("NewComputerModern10")
                : Buffer.from("NewComputerModern10", "utf16le").swap16();
            source.copy(original, start);
          }
        }
      }
      return original;
    };
    await stageAssets(out, fetch);
    expect(calls).toEqual([]);
    const stamps = join(parent, ".font-cache.json");
    const stale = JSON.parse(read(stamps));
    stale["DejaVuSansMono.ttf"].stamp = "old";
    writeFileSync(stamps, JSON.stringify(stale));
    writeFileSync(join(dir, "NewCM10-Regular.otf"), "truncated");
    writeFileSync(join(dir, "personal.txt"), "custom");
    await stageAssets(out, fetch);
    expect(calls.sort()).toEqual(["DejaVuSansMono.ttf", "NewCM10-Regular.otf"]);
    expect(read(join(dir, "personal.txt"))).toBe("custom");
    await stageAssets(out, async () => {
      throw Error("offline");
    });
    const data = JSON.parse(read(join(out, "font-inventory.json")));
    expect(data).toHaveLength(19);
    for (const face of data)
      expect(hash(readFileSync(join(dir, face.file)))).toBe(face.sha256);
    const before = read(stamps);
    writeFileSync(join(dir, "Inter_700Bold.ttf"), "short");
    await expect(
      stageAssets(out, async () => Buffer.from("invalid")),
    ).rejects.toThrow("checksum");
    expect(read(stamps)).toBe(before);
    writeFileSync(join(dir, "unknown.otf"), "unlisted");
    await expect(stageAssets(out, fetch)).rejects.toThrow("Unlisted");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

it("renders notices offline and marks the actual fork revision", () => {
  const html = noticesHtml({
    ACCAPO_REVISION: revision,
    ACCAPO_SOURCE_URL: "https://example.org/fork",
  });
  expect(html).toContain("https://example.org/fork/tree/" + revision);
  for (const text of [
    "GNU AFFERO GENERAL PUBLIC LICENSE",
    "DejaVu",
    "Typst-NOTICE",
    "GUST Font License",
  ])
    expect(html).toContain(text);
  expect(noticesHtml({})).toContain("unknown (local build)");
  expect(() => noticesHtml({}, [{ notice: "missing.txt" }])).toThrow(
    "Missing attribution",
  );
});

it("uses the current Node registry bytes without touching tracked files", () => {
  const parent = tmp();
  try {
    const dir = "apps/web/e2e/fixtures/registry/";
    const { artifacts, integrity } = buildAll();
    const snapshot = () =>
      [
        "integrity.json",
        ...Object.keys(artifacts).map((file) => "preview/" + file),
      ].map((path) => hash(readFileSync(dir + path)));
    const before = snapshot();
    const path = join(parent, "integrity.json");
    execFileSync(
      process.execPath,
      [dir + "build-packages.mjs", "--manifest-only"],
      { env: { ...process.env, REGISTRY_INTEGRITY_FILE: path } },
    );
    expect(JSON.parse(read(path))).toEqual(integrity);
    expect(Object.values(integrity).map((entry) => entry.sha256)).toEqual(
      Object.values(artifacts).map(hash),
    );
    expect(snapshot()).toEqual(before);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

it.each(["stable", "commit-" + revision])(
  "treats ambiguous registry reads as errors for %s",
  async (tag) => {
    const ref = "ghcr.io/test/image:" + tag;
    const invoke = (message) => () => {
      throw Object.assign(Error(message), { status: 1, stderr: message });
    };
    const wait = async () => {};
    for (const message of [
      "timeout",
      "denied",
      "unexpected status: 503",
      "not found",
    ])
      await expect(
        inspectReference(ref, invoke(message), wait),
      ).rejects.toThrow(message);
    expect(
      await inspectReference(ref, invoke("no such manifest: " + ref), wait),
    ).toBeNull();
    const version = tag === "stable" ? "2026.12.1" : "2026.12.25.1";
    const labels = {
      "org.opencontainers.image.revision": revision,
      "org.opencontainers.image.version": version,
    };
    const inspect = () =>
      JSON.stringify([{ Config: { Labels: labels }, RepoDigests: [digest] }]);
    let attempts = 0;
    const retried = await inspectReference(
      ref,
      (args) => {
        if (args[0] === "manifest" && attempts++ === 0) throw Error("503");
        return inspect();
      },
      wait,
    );
    expect(retried).toEqual({ revision, version, image: digest });
    delete labels["org.opencontainers.image.revision"];
    await expect(inspectReference(ref, inspect, wait)).rejects.toThrow(
      /reconcile/i,
    );
  },
);

it.each(["SIGTERM", "SIGINT", "stall"])(
  "preserves the first process drain deadline after %s",
  async (second) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import {drainOnSignal} from "./scripts/drain.mjs";
    import {createServer} from "node:http";
    let held;
    const server = createServer((_,response) => { held = response; process.send("held"); });
    server.listen(0,"127.0.0.1",()=>fetch("http://127.0.0.1:"+server.address().port).catch(()=>{}));
    drainOnSignal(done => {
      process.send("draining");
      server.close(done);
    },1000);
    process.on("message",()=>{ held.setHeader("Connection","close"); held.end("done"); });
  `,
      ],
      { stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    const messages = [];
    child.on("message", (msg) => messages.push(msg));
    const exit = once(child, "exit");
    try {
      expect(await once(child, "message")).toContain("held");
      child.kill("SIGTERM");
      expect(await once(child, "message")).toContain("draining");
      const start = Date.now();
      await new Promise((resolve) =>
        setTimeout(resolve, second === "stall" ? 650 : 40),
      );
      child.kill(second === "SIGINT" ? "SIGINT" : "SIGTERM");
      if (second !== "stall") child.send("release");
      expect(await exit).toEqual([second === "stall" ? 1 : 0, null]);
      expect(messages).toEqual(["held", "draining"]);
      if (second === "stall") expect(Date.now() - start).toBeLessThan(1500);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  },
);

it.each([
  ["deploy/k8s", "ghcr.io/test/image:latest", /pinned by digest.*image:latest/],
  ["deploy/nowhere", digest, /deployment in this checkout.*deploy\/nowhere/],
])("render-deployment says why it refuses %s %s", (target, image, reason) => {
  const run = spawnSync("scripts/render-deployment", [target, image], {
    encoding: "utf8",
  });
  expect(run.status).toBe(2);
  expect(run.stdout).toBe("");
  expect(run.stderr).toMatch(reason);
  expect(run.stderr).toMatch(/Usage:/);
});
