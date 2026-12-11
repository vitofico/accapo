import { expect, it } from "vitest";
import { createCompileApp } from "./index.js";

it("exposes aggregate metrics only with an operator token and releases cancellation capacity", async () => {
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const app = createCompileApp({
    maxConcurrentCompiles: 1,
    metricsToken: "operator-only",
    backend: {
      check: async (_input, options) =>
        new Promise((_resolve, reject) => {
          started();
          options!.signal!.addEventListener(
            "abort",
            () => reject(new DOMException("stopped", "AbortError")),
            { once: true },
          );
        }),
      render: async () => {
        throw Error("unused");
      },
      export: async () => {
        throw Error("unused");
      },
    },
  });
  expect((await app.request("/metrics")).status).toBe(401);
  const controller = new AbortController();
  const first = app.request("/compile", {
    method: "POST",
    body: JSON.stringify({ op: "check", input: "PRIVATE_SOURCE" }),
    headers: { "content-type": "application/json" },
    signal: controller.signal,
  });
  await running;
  const saturated = await app.request("/compile", {
    method: "POST",
    body: JSON.stringify({ op: "check", input: "next" }),
    headers: { "content-type": "application/json" },
  });
  expect(saturated.status).toBe(503);
  expect(saturated.headers.get("Retry-After")).toBe("1");
  controller.abort();
  expect((await first).status).toBe(408);
  const metrics = await app.request("/metrics", {
    headers: { authorization: "Bearer operator-only" },
  });
  const body = await metrics.json();
  expect(body).toMatchObject({
    admitted: 1,
    cancelled: 1,
    rejected: 1,
    active: 0,
  });
  expect(JSON.stringify(body)).not.toContain("PRIVATE_SOURCE");
});

it("keeps metrics disabled by default and rejects new work while draining", async () => {
  const app = createCompileApp({
    isDraining: () => true,
    backend: {
      check: async () => {
        throw Error("must not run");
      },
      render: async () => {
        throw Error("unused");
      },
      export: async () => {
        throw Error("unused");
      },
    },
  });
  expect((await app.request("/metrics")).status).toBe(404);
  expect((await app.request("/readyz")).status).toBe(503);
  expect((await app.request("/healthz")).status).toBe(200);
  expect(
    (await app.request("/compile", { method: "POST", body: "invalid input" }))
      .status,
  ).toBe(503);
});

it("reports bounded parent-cache saturation as retryable capacity", async () => {
  const { RegistryBusyError } = await import("./registry-resolver.js");
  const app = createCompileApp({
    backend: {
      check: async () => {
        throw new RegistryBusyError();
      },
      render: async () => {
        throw Error("unused");
      },
      export: async () => {
        throw Error("unused");
      },
    },
  });
  const response = await app.request("/compile", {
    method: "POST",
    body: JSON.stringify({ op: "check", input: "test" }),
    headers: { "content-type": "application/json" },
  });
  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("1");
});
