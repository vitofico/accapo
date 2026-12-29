import { describe, it, expect, vi } from "vitest";
import { connectCompilerWorker, CompileTimeoutError } from "./index.js";
import type { CompilerAssets, CompilerWorkerHandle } from "./index.js";
import type { WorkerResponse } from "./worker-protocol.js";

/**
 * A fake, in-process `CompilerWorkerHandle`. It records every `postMessage`,
 * lets the test deliver `WorkerResponse`s back to listeners, and tracks
 * `terminate()`. No real worker / WASM — this pins the production wiring that
 * `connectCompilerWorker` builds a respawn factory reachable in the browser path
 * (not just the directly-injected CompilerClient seam).
 */
interface FakeWorker extends CompilerWorkerHandle {
  posts: unknown[];
  terminated: boolean;
  deliver(message: WorkerResponse): void;
  fire(type: "error" | "messageerror"): void;
}

function makeFakeWorkerFactory() {
  const workers: FakeWorker[] = [];
  const createWorker = (): CompilerWorkerHandle => {
    const listeners = new Map<string, Set<(event: MessageEvent) => void>>();
    const emit = (type: string, event: MessageEvent) => {
      for (const handler of [...(listeners.get(type) ?? [])]) handler(event);
    };
    const fake: FakeWorker = {
      posts: [],
      terminated: false,
      postMessage(message: unknown) {
        fake.posts.push(message);
      },
      addEventListener(type, handler) {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(handler));
      },
      removeEventListener(type, handler) {
        listeners.get(type)?.delete(handler);
      },
      terminate() {
        fake.terminated = true;
      },
      deliver(message: WorkerResponse) {
        emit("message", { data: message } as MessageEvent);
      },
      fire(type) {
        emit(type, {} as MessageEvent);
      },
    };
    workers.push(fake);
    return fake;
  };
  return { createWorker, workers };
}

const ASSETS: CompilerAssets = {
  wasmUrl: "/compiler.wasm",
  rendererUrl: "/renderer.wasm",
  fontAssetPrefix: "/fonts/",
};

describe("connectCompilerWorker — production respawn wiring", () => {
  it("respawns a wedged worker on the timeout path", async () => {
    const { createWorker, workers } = makeFakeWorkerFactory();

    const connecting = connectCompilerWorker(createWorker, ASSETS, {
      timeoutMs: 20,
    });
    // The first worker must be created and receive an `init` post.
    expect(workers).toHaveLength(1);
    expect((workers[0]!.posts[0] as { type: string }).type).toBe("init");

    // Reply ready so the connect promise resolves (callers leave their loading state).
    workers[0]!.deliver({ type: "ready" });
    const compiler = await connecting;

    // A check the worker NEVER answers → the per-job timeout fires, terminates the
    // wedged worker, and respawns a fresh one.
    await expect(compiler.check("= Hi")).rejects.toBeInstanceOf(
      CompileTimeoutError,
    );

    expect(workers[0]!.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    expect(workers[1]!.terminated).toBe(false);
    // The respawned worker received the SAME init message.
    expect((workers[1]!.posts[0] as { type: string }).type).toBe("init");
  });

  it("rejects when the first worker fails to initialize", async () => {
    const { createWorker, workers } = makeFakeWorkerFactory();
    const connecting = connectCompilerWorker(createWorker, ASSETS);
    workers[0]!.deliver({ type: "init_error", message: "boom" });
    await expect(connecting).rejects.toThrow("boom");
    expect(workers[0]!.terminated).toBe(true);
  });
  it("clears startup timeout once the compiler is ready", async () => {
    vi.useFakeTimers();
    try {
      const { createWorker, workers } = makeFakeWorkerFactory();
      const connecting = connectCompilerWorker(createWorker, ASSETS, {
        timeoutMs: 20,
      });
      workers[0]!.deliver({ type: "ready" });
      const compiler = await connecting;
      await vi.advanceTimersByTimeAsync(40);
      expect(workers[0]!.terminated).toBe(false);
      compiler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the first worker when its initial post throws", async () => {
    const { createWorker, workers } = makeFakeWorkerFactory();
    const connecting = connectCompilerWorker(() => {
      const worker = createWorker();
      worker.postMessage = () => {
        throw new Error("worker unavailable");
      };
      return worker;
    }, ASSETS);
    await expect(connecting).rejects.toThrow("worker unavailable");
    expect(workers[0]!.terminated).toBe(true);
  });

  it("bounds a silent worker startup and releases its worker", async () => {
    vi.useFakeTimers();
    try {
      const { createWorker, workers } = makeFakeWorkerFactory();
      const connecting = connectCompilerWorker(createWorker, ASSETS, {
        timeoutMs: 20,
      });
      const rejected = expect(connecting).rejects.toThrow("could not be loaded");
      await vi.advanceTimersByTimeAsync(20);
      await rejected;
      expect(workers[0]!.terminated).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps waiting for a slow download and gives up 30 s after the last byte", async () => {
    vi.useFakeTimers();
    try {
      const { createWorker, workers } = makeFakeWorkerFactory();
      const connecting = connectCompilerWorker(createWorker, ASSETS);
      const rejected = expect(connecting).rejects.toThrow("could not be loaded");
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(29_000);
        workers[0]!.deliver({ type: "init_progress" });
      }
      await vi.advanceTimersByTimeAsync(29_999);
      expect(workers[0]!.terminated).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expect(workers[0]!.terminated).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["error", "messageerror"] as const)(
    "rejects at once when the first worker fires %s",
    async (type) => {
      const { createWorker, workers } = makeFakeWorkerFactory();
      const connecting = connectCompilerWorker(createWorker, ASSETS, {
        timeoutMs: 0, // no timer could end this wait
      });
      workers[0]!.fire(type);
      await expect(connecting).rejects.toThrow("could not be loaded");
      expect(workers[0]!.terminated).toBe(true);
    },
  );

  it("ends the waiting jobs of a crashed worker and replaces it on the next request", async () => {
    const { createWorker, workers } = makeFakeWorkerFactory();
    const connecting = connectCompilerWorker(createWorker, ASSETS);
    workers[0]!.deliver({ type: "ready" });
    const compiler = await connecting;
    const waiting = [compiler.check("= One"), compiler.export("= One")];
    workers[0]!.fire("error");
    for (const job of waiting)
      await expect(job).rejects.toThrow("could not be loaded");
    expect(workers[0]!.terminated).toBe(true);
    expect(workers).toHaveLength(1); // nothing to compile, so nothing to load

    const next = compiler.check("= Two");
    workers[1]!.deliver({
      type: "check_result",
      jobId: (workers[1]!.posts[1] as { jobId: number }).jobId,
      result: { ok: true, diagnostics: [], pageCount: 1, durationMs: 0 },
    });
    expect((await next).ok).toBe(true);
    compiler.dispose();
  });
});
