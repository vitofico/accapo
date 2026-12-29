import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnectorToken } from "@galley/auth";
import { FsCapabilityRoomRegistry, FsConnectorTokenStore } from "@galley/persistence";
import { createConnectorApp } from "./app.js";
import { buildConnectorDeps, createStateSweep } from "./wiring.js";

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

describe("storage faults", () => {
  const withDirs = async (run: (dataDir: string, stateDir: string, log: string[]) => Promise<void>) => {
    const root = await mkdtemp(join(tmpdir(), "galley-storage-fault-"));
    const log: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line: string) => { log.push(line); });
    try {
      await run(join(root, "data"), join(root, "state"), log);
      expect(log.join()).not.toContain(root);
    } finally {
      spy.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  };

  it("answers 503 while token records cannot be read, and 401 only for a token that is not valid", () =>
    withDirs(async (dataDir, _state, log) => {
      const issued = await createConnectorToken(new FsConnectorTokenStore(dataDir), {
        body: { name: "client", expiresInDays: 30 }, userId: "alice", nowMs: Date.now(),
      });
      if (issued.status !== 200) throw Error("token not issued");
      const real = buildConnectorDeps({ port: 0, dataDir, syncUrl: "ws://127.0.0.1:1" });
      const listProjects = vi.fn(async () => []);
      const app = createConnectorApp({ ...real, listProjects });
      const ask = (bearer: string) => app.request("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer}`, "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_projects", arguments: {} } }),
      });
      expect((await ask(token)).status).toBe(401);
      expect((await ask(issued.body.token)).status).toBe(200);
      expect(listProjects).toHaveBeenCalledTimes(1);

      // The records' directory turns into a file: every read fails, and not with "no such file".
      const dir = join(dataDir, "connector-tokens");
      await rm(dir, { recursive: true });
      await writeFile(dir, "");
      for (let i = 0; i < 2; i++) {
        const down = await ask(issued.body.token);
        expect([down.status, down.headers.get("retry-after")]).toEqual([503, "2"]);
      }
      expect(listProjects).toHaveBeenCalledTimes(1);
      expect(log).toEqual(["galley connector: reading access tokens fails (ENOTDIR)"]);

      await rm(dir);
      expect((await ask(token)).status).toBe(401);
      expect(log.at(-1)).toBe("galley connector: reading access tokens works again");
      expect(log).toHaveLength(2);
    }));

  it("logs a failing cleanup of disconnected projects once, and its recovery", () =>
    withDirs(async (dataDir, stateDir, log) => {
      await new FsCapabilityRoomRegistry(dataDir).put({
        version: 1, roomId: `share-${"a".repeat(32)}`, kind: "connector", createdBy: "alice",
        createdAtMs: Date.now(), projectId: "p", reviewMode: "auto",
      });
      await mkdir(stateDir);
      await writeFile(join(stateDir, "checkpoints"), ""); // not a directory: it cannot be listed
      const sweep = createStateSweep({ port: 0, dataDir, stateDir, syncUrl: "ws://127.0.0.1:1" });
      for (let i = 0; i < 3; i++) await sweep();
      expect(log).toEqual(["galley connector: erasing the state of disconnected projects fails (ENOTDIR)"]);
      await rm(join(stateDir, "checkpoints"));
      for (let i = 0; i < 2; i++) await sweep();
      expect(log).toHaveLength(2);
      expect(log[1]).toContain("works again");
    }));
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
