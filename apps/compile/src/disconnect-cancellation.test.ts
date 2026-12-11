import { expect, it } from "vitest";
import { request } from "node:http";
import { serve } from "@hono/node-server";
import { createCompileApp } from "./index.js";
import {
  createIsolatedBackend,
  realWorkerFactory,
} from "./isolated-backend.js";

it("a real HTTP disconnect terminates its real compiling worker and returns the slot", async () => {
  let signalStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  let stopped = 0;
  const make = realWorkerFactory();
  const backend = createIsolatedBackend({
    timeoutMs: 10_000,
    createWorker: () => {
      const worker = make();
      worker.onStarted?.(() => signalStarted());
      return {
        ...worker,
        terminate: async () => {
          const result = await worker.terminate();
          stopped++;
          return result;
        },
      };
    },
  });
  const app = createCompileApp({
    backend,
    maxConcurrentCompiles: 1,
    metricsToken: "fixture-only",
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise<void>((resolve, reject) => {
    const error = (reason: Error) => reject(reason);
    server.once("error", error);
    if (server.listening) {
      server.removeListener("error", error);
      resolve();
    } else
      server.once("listening", () => {
        server.removeListener("error", error);
        resolve();
      });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test port");
  const body = JSON.stringify({
    op: "check",
    input: "#for i in range(20000) [ #str(i) #lorem(40) #pagebreak() ]",
  });
  const client = request({
    host: "127.0.0.1",
    port: address.port,
    path: "/compile",
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    },
  });
  client.on("error", () => {});
  client.end(body);
  try {
    await started;
    const busy = await app.request("/compile", {
      method: "POST",
      body: JSON.stringify({ op: "check", input: "another" }),
      headers: { "content-type": "application/json" },
    });
    expect(busy.status).toBe(503);
    client.destroy();
    await expect
      .poll(
        async () => {
          const response = await app.request("/metrics", {
            headers: { authorization: "Bearer fixture-only" },
          });
          return response.json();
        },
        { timeout: 5000, interval: 20 },
      )
      .toMatchObject({ cancelled: 1, active: 0 });
    expect(stopped).toBe(1);
    const next = await app.request("/compile", {
      method: "POST",
      body: JSON.stringify({ op: "check", input: "Recovered" }),
      headers: { "content-type": "application/json" },
    });
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({ ok: true });
  } finally {
    client.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30_000);
