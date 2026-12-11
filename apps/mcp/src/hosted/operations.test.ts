import { describe, expect, it } from "vitest";
import { createConnectorApp } from "./app.js";

const base = {
  authenticate: async () => null,
  listProjects: async () => [],
  withProject: async () => {
    throw Error("unused");
  },
};
describe("connector operational boundaries", () => {
  it("keeps liveness available while dependency readiness fails and recovers", async () => {
    let ready = false;
    const app = createConnectorApp({
      ...base,
      checkReadiness: async () => ready,
    });
    expect((await app.request("/healthz")).status).toBe(200);
    expect((await app.request("/readyz")).status).toBe(503);
    ready = true;
    expect((await app.request("/readyz")).status).toBe(200);
  });
  it("refuses new work during drain before authenticating or applying, with aggregate diagnostics", async () => {
    let calls = 0;
    const app = createConnectorApp({
      ...base,
      authenticate: async () => {
        calls++;
        return null;
      },
      isDraining: () => true,
      operations: { token: "ops-secret" },
    });
    const response = await app.request("/mcp/gly_private", {
      method: "POST",
      body: "private source",
    });
    expect(response.status).toBe(503);
    expect(calls).toBe(0);
    expect((await app.request("/readyz")).status).toBe(503);
    const metrics = await app.request("/metrics", {
      headers: { authorization: "Bearer ops-secret" },
    });
    const text = await metrics.text();
    expect(JSON.parse(text).refused).toBe(1);
    for (const secret of ["gly_private", "private source", "ops-secret"])
      expect(text).not.toContain(secret);
  });
});
