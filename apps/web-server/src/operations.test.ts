import { describe, expect, it } from "vitest";
import { createWebServerApp } from "./index.js";

describe("web operational boundaries", () => {
  it("counts held requests exactly once and excludes monitoring traffic", async () => {
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    const waiting = new Promise<void>((done) => { entered = done; });
    const app = createWebServerApp({
      files: { read: async (name) => {
        if (name === "held.js") { entered(); await held; }
        return new Uint8Array([1]);
      } },
      operations: { token: "test" },
    });
    const poll = async () => {
      for (const path of ["/healthz", "/readyz", "/internal/installation"]) await app.request(path);
      return (await app.request("/metrics", { headers: { authorization: "Bearer test" } })).json();
    };
    expect(await poll()).toMatchObject({ active: 0, completed: 0 });
    const pending = app.request("/held.js");
    await waiting;
    expect(await poll()).toMatchObject({ active: 1, completed: 0 });
    release();
    await pending;
    expect(await poll()).toMatchObject({ active: 0, completed: 1 });
    expect(await poll()).toMatchObject({ active: 0, completed: 1 });
  });
  it("withdraws readiness on dependency loss and drain while keeping liveness", async () => {
    let healthy = true,
      draining = false;
    const app = createWebServerApp({
      files: { read: async () => new TextEncoder().encode("<html>ok</html>") },
      checkReadiness: async () => healthy,
      isDraining: () => draining,
    });
    expect((await app.request("/readyz")).status).toBe(200);
    healthy = false;
    expect((await app.request("/readyz")).status).toBe(503);
    expect((await app.request("/healthz")).status).toBe(200);
    healthy = true;
    draining = true;
    expect((await app.request("/readyz")).status).toBe(503);
  });
  it("requires operator credentials and exposes fixed aggregate fields only", async () => {
    const app = createWebServerApp({
      files: { read: async () => null },
      operations: { token: "ops-secret" },
    });
    await app.request("/private-project-name");
    expect((await app.request("/metrics")).status).toBe(404);
    const response = await app.request("/metrics", {
      headers: { authorization: "Bearer ops-secret" },
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toContain('"completed":');
    expect(text).not.toContain("private-project-name");
    expect(text).not.toContain("ops-secret");
  });
});
