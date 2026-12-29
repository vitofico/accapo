import { describe, expect, it, vi } from "vitest";
import { createConnectorApp } from "./app.js";

// Well-formed, and granted to nobody.
const token = "gly_" + "a".repeat(43);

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
  it("logs a crash without its message or the request path", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const app = createConnectorApp({
        ...base,
        authenticate: async () => { throw new RangeError("room share-secret"); },
      });
      expect((await app.request(`/mcp/${token}`, { method: "POST" })).status).toBe(500);
      expect(log.mock.calls).toEqual([["galley connector: /mcp failed unexpectedly (RangeError)"]]);
    } finally {
      log.mockRestore();
    }
  });
});

describe("a burst of parallel calls", () => {
  const call = (app: ReturnType<typeof createConnectorApp>) => app.request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_projects", arguments: {} } }),
  });
  const appWith = (listProjects: () => Promise<[]>, options = {}) => createConnectorApp({
    ...base,
    authenticate: async () => ({ userId: "u", tokenId: "t" }) as never,
    listProjects,
    maxConcurrent: 8,
    ...options,
  });

  it("waits for a place instead of failing", async () => {
    const app = appWith(() => new Promise((resolve) => setTimeout(resolve, 50, [])));
    const answers = await Promise.all(Array.from({ length: 12 }, () => call(app)));
    expect(answers.map((answer) => answer.status)).toEqual(Array(12).fill(200));
  });

  it("still refuses when no place frees up, at once when the queue is full, and on drain", async () => {
    let finish!: () => void;
    const gate = new Promise<[]>((resolve) => { finish = () => resolve([]); });
    let draining = false;
    const app = appWith(() => gate, { maxWaiting: 1, maxWaitMs: 200, isDraining: () => draining });
    const running = Array.from({ length: 8 }, () => call(app));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const queued = call(app);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const started = Date.now();
    const full = await call(app);
    expect(Date.now() - started).toBeLessThan(150);
    expect(full.status).toBe(503);
    const late = await queued;
    expect([late.status, late.headers.get("retry-after")]).toEqual([503, "2"]);

    const drained = call(app);
    await new Promise((resolve) => setTimeout(resolve, 20));
    draining = true;
    finish();
    expect(await (await drained).json()).toEqual({ error: "draining" });
    expect((await Promise.all(running)).map((answer) => answer.status)).toEqual(Array(8).fill(200));
  });
});
