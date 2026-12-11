import { describe, expect, it } from "vitest";
import { createWebServerApp } from "./index.js";

describe("web operational boundaries", () => {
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
