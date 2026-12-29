/**
 * The Web Worker handler (docs/compiler.md). `serveWorker(scope)` installs the
 * message loop on a worker global: load WASM behind a ready/loading handshake,
 * then serve compile requests off the UI thread. Thin glue over `TypstEngine` +
 * the protocol dispatcher (the testable logic lives elsewhere).
 *
 * The worker *entry file* is first-party to the app that bundles it (so the
 * bundler can see it); that entry is one line: `serveWorker(self)`.
 */

import { fetchModule } from "./wasm-module.js";
import { TypstEngine } from "./typst-engine.js";
import { handleCompile } from "./worker-protocol.js";
import type {
  CompileRequest,
  WorkerRequest,
  WorkerResponse,
} from "./worker-protocol.js";

/** The slice of a worker global scope `serveWorker` needs. */
export interface WorkerScope {
  onmessage: ((event: { data: WorkerRequest }) => void | Promise<void>) | null;
  postMessage(message: WorkerResponse): void;
}

export function serveWorker(scope: WorkerScope): void {
  let enginePromise: Promise<TypstEngine> | null = null;
  const assets = new Map<number, Uint8Array>();
  let jobs: Promise<void> = Promise.resolve();
  // Keep the VFS lease until the client either asks for this proof's navigation
  // or supersedes it. Cancellation is cooperative between synchronous WASM calls.
  const navigation = new Map<number, { resume?: () => void; cancelled: boolean }>();

  scope.onmessage = async ({ data }) => {
    if (data.type === "init") {
      let reported = 0;
      const onProgress = () => {
        const now = Date.now();
        if (now - reported < 1000) return;
        reported = now;
        scope.postMessage({ type: "init_progress" });
      };
      enginePromise = (async () => {
        // Start both downloads before font registration. Keep the renderer
        // inside the ready handshake even though rendering itself is lazy.
        const compiler = fetchModule(data.wasmUrl, onProgress);
        const renderer = fetchModule(data.rendererUrl, onProgress);
        const [engine] = await Promise.all([
          TypstEngine.create({
            compilerModule: () => compiler,
            rendererModule: () => renderer,
            onProgress,
            ...(data.fontAssetPrefix ? { fontAssetPrefix: data.fontAssetPrefix } : {}),
          }),
          compiler,
          renderer,
        ]);
        return engine;
      })();
      try {
        await enginePromise;
        scope.postMessage({ type: "ready" });
      } catch (err) {
        enginePromise = null;
        scope.postMessage({
          type: "init_error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (data.type === "cancel" || data.type === "navigate") {
      const current = navigation.get(data.jobId);
      if (current) {
        if (data.type === "cancel") current.cancelled = true;
        current.resume?.();
      }
      return;
    }

    if (!enginePromise) {
      scope.postMessage({
        type: "error",
        jobId: data.jobId,
        message: "compiler not initialized",
      });
      return;
    }
    const readyEngine = enginePromise;
    const ticket: { resume?: () => void; cancelled: boolean } = { cancelled: false };
    if (data.type === "render" && data.deferSourceMap) navigation.set(data.jobId, ticket);
    jobs = jobs
      .then(async () => {
        for (const id of data.releaseAssets ?? []) assets.delete(id);
        const once = new Map<number, Uint8Array>();
        for (const asset of data.newAssets ?? [])
          (asset.id < 0 ? once : assets).set(asset.id, asset.bytes);
        if (data.assetRefs && typeof data.input !== "string") {
          const binaries = data.assetRefs.map(({ path, id }) => ({
            path,
            bytes: (id < 0 ? once : assets).get(id),
          }));
          if (binaries.some((b) => !b.bytes)) {
            scope.postMessage({
              type: "error",
              jobId: data.jobId,
              message: "compiler asset registration missing",
            });
            return;
          }
          data.input = {
            ...data.input,
            binaryFiles: binaries as Array<{ path: string; bytes: Uint8Array }>,
          };
        }
        const engine = await readyEngine;
        const deferred = data.type === "render" && data.deferSourceMap;
        let proofSent = false;
        let started = false;
        const result = await handleCompile(
          engine,
          data as CompileRequest,
          deferred
            ? (proof) => {
                proofSent = true;
                scope.postMessage({
                  type: "render_result",
                  jobId: data.jobId,
                  result: proof,
                  sourceMapPending: true,
                });
              }
            : undefined,
          async () => {
            if (ticket.cancelled) return false;
            if (!started) {
              started = true;
              await new Promise<void>((resume) => { ticket.resume = resume; });
            } else {
              await new Promise<void>((resume) => setTimeout(resume, 0));
            }
            return !ticket.cancelled;
          },
        );
        if (proofSent && result.type === "render_result") {
          scope.postMessage({
            type: "source_map_result",
            jobId: data.jobId,
            sourceMap: result.result.sourceMap ?? null,
          });
        } else scope.postMessage(result);
      })
      .catch((error: unknown) => {
        scope.postMessage({
          type: "error",
          jobId: data.jobId,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    try { await jobs; } finally { navigation.delete(data.jobId); }
  };
}
