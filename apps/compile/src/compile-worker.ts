/**
 * The `worker_thread` entry for terminable compile isolation (see
 * isolated-backend.ts). Runs the real Node `TypstEngine` inside a worker thread:
 * load WASM once, then serve one compile job per message, posting the result (or
 * a compile-level error) back to the main thread.
 *
 * Why a worker_thread: a runaway/infinite Typst compile is synchronous WASM that
 * the event loop can't interrupt. Running it here lets the main thread `terminate()`
 * the whole thread on timeout — the only reliable way to stop wedged sync WASM.
 *
 * Results cross the thread boundary by structured clone: diagnostics/pages are
 * plain objects/strings, and PDF bytes are a `Uint8Array` (clone-safe). The HTTP
 * layer base64-encodes the PDF on the wire; that is not this thread's concern.
 *
 * HOW THIS ENTRY IS REACHED: a worker thread does not inherit tsx's loader hooks,
 * so it cannot import this `.ts` file directly. When the service runs from TS
 * source (the runtime image / k8s deploy: `tsx src/server.ts`), `realWorkerFactory`
 * spawns `compile-worker-boot.mjs`, which registers tsx inside the thread and then
 * imports this module; a compiled `tsc` build spawns the emitted sibling `.js`
 * instead. That choice is deterministic — see `defaultWorkerEntry` in
 * isolated-backend.ts.
 *
 * Coverage: the timeout+terminate mechanism is proven against a fake worker in
 * isolated-backend.test.ts, the inline engine's real-WASM behavior in
 * compile-server.test.ts, and THIS entry — loaded in a real thread running the
 * real WASM engine, including a genuine mid-compile terminate — in
 * isolated-real-worker.test.ts (via its own explicit bootstrap, covering the
 * worker protocol). The zero-arg DEFAULT resolution that production actually uses
 * is pinned separately in isolated-default-entry.test.ts; that pin is what stops
 * this entry from silently becoming unreachable again.
 */
import { RegistryBusyError } from "./registry-resolver.js";
import type { PackageSpec, PackageFile } from "@galley/compiler";
import type {
  PackageFilesRequest,
  PackageFilesReply,
} from "./package-cache-protocol.js";
import { parentPort, workerData } from "node:worker_threads";
import type { CompileBackend } from "./index.js";
import {
  MutablePackageResolver,
  createPackageAwareBackend,
  prewarmFromRegistry,
  type WorkerRegistryConfig,
} from "./package-compile.js";
import { createNodeEngine, type WorkerModules } from "./engine.js";
import type { IsolatedJob, IsolatedReply } from "./isolated-backend.js";

if (!parentPort) {
  throw new Error("compile-worker must be run as a worker_thread");
}
const port = parentPort;
let activeJobId = 0;
let packageSequence = 0;
const packageReplies = new Map<
  number,
  { resolve: (files: PackageFile[]) => void; reject: (error: Error) => void }
>();
function requestPackageFiles(spec: PackageSpec): Promise<PackageFile[]> {
  if (packageReplies.size)
    return Promise.reject(new Error("package request already pending"));
  const requestId = ++packageSequence;
  return new Promise((resolve, reject) => {
    packageReplies.set(requestId, { resolve, reject });
    port.postMessage({
      type: "package_files_request",
      jobId: activeJobId,
      requestId,
      spec,
    } satisfies PackageFilesRequest);
  });
}

// One engine per thread (WASM init is expensive; the thread is per-compile, so
// this runs once before the single job it will serve). A trusted registry config
// comes only from the parent; absent config keeps packages fail-closed.
async function createWorkerEngine(): Promise<CompileBackend> {
  const registry = workerData?.registry as WorkerRegistryConfig | undefined;
  const modules = workerData?.modules as WorkerModules | undefined;
  if (!registry) return createNodeEngine(undefined, modules);
  const holder = new MutablePackageResolver();
  const engine = await createNodeEngine(holder, modules);
  return createPackageAwareBackend({
    engine,
    holder,
    prewarm: prewarmFromRegistry({
      ...registry,
      ...(workerData?.parentPackageCache
        ? { loadPackageFiles: requestPackageFiles }
        : {}),
    }),
  });
}
let enginePromise: Promise<CompileBackend> | null = null;
function engine(): Promise<CompileBackend> {
  enginePromise ??= createWorkerEngine();
  return enginePromise;
}

port.on("message", async (job: IsolatedJob | PackageFilesReply) => {
  if ("type" in job) {
    if (job.type === "package_files_reply") {
      const pending = packageReplies.get(job.requestId);
      packageReplies.delete(job.requestId);
      if (job.files) pending?.resolve(job.files);
      else
        pending?.reject(
          job.busy ? new RegistryBusyError() : new Error("package unavailable"),
        );
    }
    return;
  }
  activeJobId = job.jobId;
  try {
    const eng = await engine();
    let result: unknown;
    port.postMessage({ type: "compile_started", jobId: job.jobId });
    switch (job.op) {
      case "check":
        result = await eng.check(job.input);
        break;
      case "render":
        result = await eng.render(job.input);
        break;
      case "export":
        result = await eng.export(job.input);
        break;
      default: {
        // Exhaustiveness: a new CompileOp must be handled here or this won't compile.
        const _x: never = job.op;
        throw new Error(`unknown compile op: ${String(_x)}`);
      }
    }
    const reply: IsolatedReply = { jobId: job.jobId, result };
    port.postMessage(reply);
  } catch (err) {
    const reply: IsolatedReply = {
      jobId: job.jobId,
      ...(err instanceof RegistryBusyError
        ? { unavailable: "capacity" as const }
        : { error: err instanceof Error ? err.message : String(err) }),
    };
    port.postMessage(reply);
  }
});
