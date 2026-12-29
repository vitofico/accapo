import { expect, it, vi } from "vitest";
import { createCompileApp } from "./index.js";
import { CompileUnavailableError } from "./isolated-backend.js";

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

it("logs and counts each failed compile by cause, never its text", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const fail = (error: Error) => async () => {
      throw error;
    };
    const app = createCompileApp({
      metricsToken: "operator-only",
      backend: {
        check: fail(new CompileUnavailableError("killed", "timeout")),
        render: fail(
          new CompileUnavailableError(
            "worker faulted: PRIVATE_SOURCE",
            "fault",
          ),
        ),
        export: fail(new Error("unexpected PRIVATE_SOURCE")),
      },
    });
    const post = (op: string) =>
      app.request("/compile", {
        method: "POST",
        body: JSON.stringify({ op, input: "PRIVATE_SOURCE é" }),
      });
    const stopped = await post("check");
    expect(stopped.status).toBe(503);
    expect(await stopped.json()).toEqual({
      error: "compile unavailable",
      code: "timeout",
    });
    const crashed = await post("render");
    expect(crashed.status).toBe(503);
    expect(await crashed.json()).toMatchObject({ code: "fault" });
    expect((await post("export")).status).toBe(500);
    expect(
      log.mock.calls.map(([line]) => String(line).replace(/ms=\d+/, "ms=N")),
    ).toEqual([
      "[galley/compile] check failed: reason=timeout ms=N bytes=42",
      "[galley/compile] render failed: reason=fault ms=N bytes=43",
      "[galley/compile] export failed: reason=error ms=N bytes=43",
    ]);
    const metrics = await app.request("/metrics", {
      headers: { authorization: "Bearer operator-only" },
    });
    expect(await metrics.json()).toMatchObject({
      failed: 3,
      failures: { timeout: 1, fault: 1, error: 1 },
    });
  } finally {
    log.mockRestore();
  }
});
