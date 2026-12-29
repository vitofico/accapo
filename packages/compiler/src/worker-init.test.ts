import { expect, it, vi } from "vitest";
import { fetchModule } from "./wasm-module.js";
import { serveWorker, type WorkerScope } from "./worker.js";

// Exercise the real asset loader without a dependency on staged fonts.
vi.mock("@myriaddreamin/typst.ts/compiler", () => ({
  createTypstCompiler: () => ({ init: vi.fn() }),
}));

const assets = {
  type: "init",
  wasmUrl: "/app/compiler.wasm",
  rendererUrl: "/app/renderer.wasm",
  fontAssetPrefix: "/app/fonts",
} as const;

it("requests bundled fonts before WASM arrives and waits for the renderer", async () => {
  const postMessage = vi.fn();
  const scope: WorkerScope = { onmessage: null, postMessage };
  serveWorker(scope);
  const pending = new Map<string, (response: Response) => void>();
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      (url) =>
        new Promise<Response>((resolve) => pending.set(String(url), resolve)),
    );
  try {
    const ready = scope.onmessage!({ data: assets });
    const urls = [...pending.keys()];
    expect(urls).toContain("/app/fonts/LibertinusSerif-Regular.otf");
    expect(urls).toContain("/app/fonts/NewCMMath-Regular.otf");
    expect(urls.length).toBe(fetcher.mock.calls.length);
    for (const [url, resolve] of pending) {
      if (url === assets.rendererUrl) continue;
      expect(url === assets.wasmUrl || url.startsWith("/app/fonts/")).toBe(
        true,
      );
      resolve(new Response());
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(postMessage).not.toHaveBeenCalled();
    pending.get(assets.rendererUrl)!(new Response());
    await ready;
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "ready" });
    expect(fetcher).toHaveBeenCalledTimes(urls.length);
  } finally {
    fetcher.mockRestore();
  }
});

it.each([assets.rendererUrl, "/app/fonts/NewCMMath-Regular.otf"])(
  "reports an init error if %s fails",
  async (missing) => {
    const postMessage = vi.fn();
    const scope: WorkerScope = { onmessage: null, postMessage };
    serveWorker(scope);
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async (url) =>
          new Response(null, { status: url === missing ? 404 : 200 }),
      );
    try {
      await scope.onmessage!({ data: assets });
      expect(postMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: "init_error" }),
      );
    } finally {
      fetcher.mockRestore();
    }
  },
);

it("reports a download that is still running, at most once a second", async () => {
  const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const postMessage = vi.fn();
  const scope: WorkerScope = { onmessage: null, postMessage };
  serveWorker(scope);
  let slow!: ReadableStreamDefaultController<Uint8Array>;
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
    async (url) =>
      new Response(
        url === assets.wasmUrl
          ? new ReadableStream({ start: (controller) => void (slow = controller) })
          : null,
      ),
  );
  let now = 1_000_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const progress = () =>
    postMessage.mock.calls.filter(([m]) => m.type === "init_progress").length;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  try {
    const ready = scope.onmessage!({ data: assets });
    await settle();
    expect(progress()).toBe(0);
    slow.enqueue(wasm.slice(0, 2));
    slow.enqueue(wasm.slice(2, 4));
    await settle();
    expect(progress()).toBe(1);
    now += 1000;
    slow.enqueue(wasm.slice(4));
    await settle();
    expect(progress()).toBe(2);
    slow.close();
    await ready;
    expect(postMessage).toHaveBeenLastCalledWith({ type: "ready" });
  } finally {
    clock.mockRestore();
    fetcher.mockRestore();
  }
});

it("compiles WASM streams and accepts bytes from generic static hosts", async () => {
  const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(wasm, { headers: { "Content-Type": "application/wasm" } }),
    )
    .mockResolvedValueOnce(
      new Response(wasm, {
        headers: { "Content-Type": "application/octet-stream" },
      }),
    );
  try {
    expect(await fetchModule(assets.wasmUrl)).toBeInstanceOf(
      WebAssembly.Module,
    );
    expect(await fetchModule(assets.rendererUrl)).toEqual(wasm);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    fetcher.mockRestore();
  }
});
