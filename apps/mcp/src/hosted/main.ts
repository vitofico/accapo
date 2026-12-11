/**
 * Entry point of the hosted connector service (ADR-0033). Run as its own
 * container from the shared image:
 *
 *   apps/mcp/node_modules/.bin/tsx apps/mcp/src/hosted/main.ts
 */
import { mkdir } from "node:fs/promises";
import { assertStorageNotQuarantined, cachedReadiness, storageReady, storageIdentity } from "@galley/persistence";
import { Server as HttpServer } from "node:http";
import { serve } from "@hono/node-server";
import { createConnectorApp } from "./app.js";
import { parseHostedConfig } from "./config.js";
import { buildConnectorDeps, createStateSweep } from "./wiring.js";

const config = parseHostedConfig(process.env);
let draining = false;
await assertStorageNotQuarantined([config.dataDir, ...(config.stateDir ? [config.stateDir] : [])]);
if (config.stateDir) await mkdir(config.stateDir, { recursive: true });
const checkReadiness = cachedReadiness(async () => {
  if (!await storageReady([{ path: config.dataDir }, ...(config.stateDir ? [{ path: config.stateDir, writable: true }] : [])])) return false;
  const relay = new URL(config.syncUrl); relay.protocol = relay.protocol === "wss:" ? "https:" : "http:";
  const endpoints = [new URL("/readyz", relay)];
  if (config.compileUrl) endpoints.push(new URL("/readyz", config.compileUrl));
  return (await Promise.all(endpoints.map(async (url) => {
    try { return (await fetch(url, { signal: AbortSignal.timeout(800), redirect: "error" })).ok; } catch { return false; }
  }))).every(Boolean);
});
const app = createConnectorApp({ ...buildConnectorDeps(config), checkReadiness, isDraining: () => draining,
  operations: {
    ...(process.env.GALLEY_METRICS_TOKEN ? { token: process.env.GALLEY_METRICS_TOKEN } : {}),
    installation: async () => ({ protocol: 1, service: "connector", ready: await checkReadiness(),
      storageIdentity: await storageIdentity(config.dataDir),
      features: { auto: Boolean(config.stateDir), compile: Boolean(config.compileUrl) } }),
  },
});
const server = serve({
  fetch: app.fetch,
  port: config.port,
  hostname: "0.0.0.0",
});
if (server instanceof HttpServer) {
  server.headersTimeout = 30_000;
  server.requestTimeout = 90_000;
}
// The request line is never logged: with the path form it carries a token.
console.error(
  `@galley/mcp hosted connector listening on :${config.port}, compile: ${config.compileUrl !== undefined ? "on" : "off"}, applies changes (Auto): ${config.stateDir !== undefined ? "on" : "off"}`,
);

// A disconnected project's checkpoints and trail are erased within a minute.
const sweep = createStateSweep(config);
void sweep();
setInterval(() => void sweep(), 30_000).unref();

const shutdown = () => {
  if (draining) return;
  draining = true;
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 95_000).unref();
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
