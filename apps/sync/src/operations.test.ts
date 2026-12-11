import { describe, expect, it } from "vitest";
import { syncOperationalResponse } from "./operations.js";

describe("relay operational boundaries", () => {
  it("withdraws dependency readiness and recovers, with opt-in aggregate metrics", async () => {
    let ready = false,
      draining = false;
    const options = {
      checkReadiness: async () => ready,
      isDraining: () => draining,
      operations: {
        token: "ops-secret",
        installation: async () => ({ service: "sync", protocol: 1 }),
      },
    };
    const metrics = () => ({
      rooms: 0,
      pendingWrites: 0,
      persistenceFailures: 0,
    });
    const request = (path: string, authorization?: string) =>
      syncOperationalResponse(path, authorization, options, metrics);
    expect((await request("/readyz")).status).toBe(503);
    ready = true;
    expect((await request("/readyz")).status).toBe(200);
    draining = true;
    expect((await request("/readyz")).status).toBe(503);
    expect((await request("/metrics")).status).toBe(404);
    const response = await request("/metrics", "Bearer ops-secret");
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({
      rooms: 0,
      pendingWrites: 0,
      persistenceFailures: 0,
    });
    expect(text).not.toContain("ops-secret");
  });
});
