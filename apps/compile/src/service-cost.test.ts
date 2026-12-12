import { it, expect, vi } from "vitest";
import { RemoteCompilerClient } from "@galley/compiler";
import {
  createCompileApp,
  createCachedReadiness,
  DEFAULT_COMPILE_LIMITS,
} from "./index.js";
const backend = {
  check: async () => ({
    ok: true,
    pageCount: 1,
    durationMs: 0,
    diagnostics: [],
  }),
  render: async () => {
    throw new Error("unexpected render");
  },
  export: async () => {
    throw new Error("unexpected export");
  },
};
it("preflights file and encoded limits against this deployment before POST", async () => {
  async function check(limits: typeof DEFAULT_COMPILE_LIMITS) {
    const app = createCompileApp({ backend, limits });
    const posts: string[] = [];
    const client = new RemoteCompilerClient({
      url: "http://local/compile",
      discoverLimits: true,
      fetch: async (url, init) => {
        if (init?.method === "POST") posts.push(String(init.body));
        return app.request(String(url), init);
      },
    });
    return { client, posts };
  }
  const ordinary = await check(DEFAULT_COMPILE_LIMITS);
  const input = {
    kind: "project" as const,
    main: "/a.typ",
    files: [{ path: "/a.typ", text: "é" }],
    binaryFiles: [{ path: "/large", bytes: new Uint8Array(3145728) }],
  };
  await expect(ordinary.client.check(input)).rejects.toThrow("/large");
  const bytes = new Uint8Array(2 * 1024 * 1024);
  await expect(
    ordinary.client.check({
      ...input,
      binaryFiles: ["/1", "/2", "/3"].map((path) => ({ path, bytes })),
    }),
  ).rejects.toThrow("request limit");
  expect(ordinary.posts).toHaveLength(0);
  const larger = await check({
    ...DEFAULT_COMPILE_LIMITS,
    maxFileBytes: 4000000,
  });
  expect((await larger.client.check(input)).ok).toBe(true);
  expect(larger.posts).toHaveLength(1);
  const text = 'é"\n𐀀';
  const maxRequestBytes = new TextEncoder().encode(
    JSON.stringify({ op: "check", input: text }),
  ).length;
  const exact = await check({ ...DEFAULT_COMPILE_LIMITS, maxRequestBytes });
  expect((await exact.client.check(text)).ok).toBe(true);
  await expect(exact.client.check(text + "a")).rejects.toThrow("request limit");
  expect(exact.posts).toHaveLength(1);
});
it("caps idle readiness starts and forwards the readiness deadline", async () => {
  vi.useFakeTimers();
  try {
    const check = vi.fn(backend.check);
    const ready = createCachedReadiness({ ...backend, check });
    for (let i = 0; i < 8640; i++) {
      await ready();
      vi.advanceTimersByTime(10000);
    }
    expect(check).toHaveBeenCalledTimes(2880);
    check.mockRejectedValueOnce(new Error("failed"));
    expect(await ready()).toBe(false);
    const abort = vi.fn();
    const timed = createCachedReadiness({
      ...backend,
      check: (_, options) =>
        new Promise((_, reject) => {
          options?.signal?.addEventListener("abort", () => {
            abort();
            reject(new Error("timeout"));
          });
        }),
    });
    const result = timed();
    await vi.advanceTimersByTimeAsync(5001);
    expect(await result).toBe(false);
    expect(abort).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
it("never starts a separate synthetic job when the last user slot is occupied", async () => {
  let done!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let calls = 0;
  const app = createCompileApp({
    maxConcurrentCompiles: 1,
    syntheticReadiness: true,
    backend: {
      ...backend,
      check: async () => {
        calls++;
        entered();
        await new Promise<void>((resolve) => {
          done = resolve;
        });
        return backend.check();
      },
    },
  });
  const job = app.request("/compile", {
    method: "POST",
    body: JSON.stringify({ input: "example", op: "check" }),
  });
  await started;
  expect(await (await app.request("/readyz")).json()).toEqual({
    ready: true,
    busy: true,
  });
  expect(calls).toBe(1);
  done();
  await job;
});
