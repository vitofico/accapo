/**
 * Main-thread side of the compiler: correlates request/response by job id and
 * supports cancellation of stale jobs (the live preview supersedes in-flight
 * compiles). The Worker is injected as a `WorkerTransport`, so the full
 * round-trip is node-testable with a simulated in-process worker.
 */

import type {
  CheckResult,
  CompileInput,
  ExportResult,
  RenderResult,
  PreviewSourceMap,
} from "@galley/shared";
import type {
  CompileRequest,
  WorkerRequest,
  WorkerResponse,
} from "./worker-protocol.js";

/**
 * The public compiler handle (docs/compiler.md). Each method takes a
 * `CompileInput` — a bare source `string` (single-file, unchanged) or a
 * `ProjectInput` (multi-file, roadmap #2).
 */
export interface Compiler {
  check(input: CompileInput): Promise<CheckResult>;
  /**
   * Render the input to preview SVG. `opts.sourceMap` (#11.3, default off) opts
   * into the best-effort forward source→preview index on the result. ADDITIVE +
   * optional: the historical 1-arg `render(input)` call is unchanged, and an
   * implementation that ignores `opts` (e.g. {@link RemoteCompilerClient}) still
   * satisfies the type — preview-sync just degrades gracefully (no map) there.
   */
  render(
    input: CompileInput,
    opts?: {
      sourceMap?: boolean;
      onSourceMap?: (map: PreviewSourceMap | null) => void;
      onBusyChange?: (
        status: { attempt: number; delayMs: number } | null,
      ) => void;
    },
  ): Promise<RenderResult>;
  export(input: CompileInput): Promise<ExportResult>;
  /** Cancel any in-flight job (stale preview, aborted agent run). */
  cancel(): void;
  /** Tear down the worker. */
  dispose(): void;
}

export interface WorkerTransport {
  post(message: WorkerRequest): void;
  onMessage(handler: (message: WorkerResponse) => void): void;
  terminate(): void;
}

export class CompileCancelledError extends Error {
  constructor() {
    super("compile cancelled");
    this.name = "CompileCancelledError";
  }
}

export class CompileTimeoutError extends Error {
  /** The limit that passed, for a caller that words the message itself. */
  readonly seconds: number;
  constructor(ms: number) {
    const seconds = Math.ceil(ms / 1000);
    super(COMPILE_TIMEOUT_MESSAGE.replace("{n}", String(seconds)));
    this.name = "CompileTimeoutError";
    this.seconds = seconds;
  }
}

/** `{n}` is the limit in seconds. */
export const COMPILE_TIMEOUT_MESSAGE =
  "The document took longer than {n} s to compile and was stopped. Shorten it or look for an endless loop, then try again.";

/** Shown when the worker itself is gone: its script, WASM or fonts did not load. */
export const COMPILER_LOST_MESSAGE =
  "The compiler could not be loaded. Check your connection, then try again or reload the page.";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
  cancelled?: boolean;
  onSourceMap?: (map: PreviewSourceMap | null) => void;
}

export interface CompilerClientOptions {
  /**
   * Per-job timeout. A compile that exceeds it rejects with
   * `CompileTimeoutError` so the caller never hangs. 0 disables it.
   */
  timeoutMs?: number;
  /** Enable only for the matching first-party worker protocol. */
  cacheBinaryAssets?: boolean;
  /**
   * Worker-factory seam. When provided, a timed-out (or cancel-abandoned) job
   * leaves the worker running a stuck sync compile — a JS timeout can't preempt
   * it — so the client `terminate()`s that wedged worker and spins a fresh one
   * via this factory. The next compile then starts clean instead of queueing
   * behind the wedged job. Each call must return a brand-new, ready transport.
   * A transport that reports `init_error` is replaced on the next request.
   *
   * Omitted (the default) keeps the legacy single-transport behavior exactly:
   * the injected `transport` is never torn down or replaced by the client.
   */
  createTransport?: () => WorkerTransport;
  /**
   * Whether a normal superseded `cancel()` (with an in-flight job) respawns the
   * worker. Default false: the live preview supersedes in-flight compiles on
   * every edit, so respawning here would terminate + reload WASM on every
   * keystroke on large docs — a severe regression. The TIMEOUT path still
   * respawns a genuinely wedged worker regardless of this flag.
   */
  respawnOnCancel?: boolean;
}

export const DEFAULT_TIMEOUT_MS = 20_000;

export class CompilerClient implements Compiler {
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly timeoutMs: number;
  private readonly createTransport: (() => WorkerTransport) | undefined;
  private readonly respawnOnCancel: boolean;
  /** The live worker. Replaced wholesale on respawn (factory mode only). */
  private transport: WorkerTransport;
  /** Once disposed, no further respawns (dispose tears the worker down for good). */
  private disposed = false;
  /** The live worker reported that it cannot run. The next request replaces it. */
  private lost = false;
  private readonly cacheBinaryAssets: boolean;
  private assetIds = new Map<Uint8Array, number>();
  private assetBytes = 0;
  private nextAssetId = 0;
  private activeRender: number | null = null;
  private queuedRender: {
    input: CompileInput;
    opts?: {
      sourceMap?: boolean;
      onSourceMap?: (map: PreviewSourceMap | null) => void;
    };
    resolve: (value: RenderResult) => void;
    reject: (error: unknown) => void;
  } | null = null;

  private drainRender(): void {
    if (this.activeRender !== null || !this.queuedRender || this.disposed)
      return;
    const next = this.queuedRender;
    this.queuedRender = null;
    this.startRender(next.input, next.opts).then(next.resolve, next.reject);
  }
  private startRender(
    input: CompileInput,
    opts?: {
      sourceMap?: boolean;
      onSourceMap?: (map: PreviewSourceMap | null) => void;
    },
  ): Promise<RenderResult> {
    return this.submit((jobId) => {
      this.activeRender = jobId;
      return {
        type: "render",
        jobId,
        input,
        ...(opts?.sourceMap ? { sourceMap: true } : {}),
        ...(opts?.onSourceMap ? { deferSourceMap: true } : {}),
      };
    }, opts?.onSourceMap);
  }

  constructor(transport: WorkerTransport, options: CompilerClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cacheBinaryAssets = options.cacheBinaryAssets ?? false;
    this.createTransport = options.createTransport;
    this.respawnOnCancel = options.respawnOnCancel ?? false;
    this.transport = transport;
    this.listen(transport);
  }

  /** A replaced worker may still have messages on the way: ignore them. */
  private listen(transport: WorkerTransport): void {
    transport.onMessage((msg) => {
      if (transport === this.transport) this.receive(msg);
    });
  }

  /**
   * Terminate the wedged worker and bind a fresh one (factory mode only). Caller
   * must have already settled all pending jobs — the new worker starts with an
   * empty correlation map, so any late message from the dead worker is dropped.
   */
  private respawn(): void {
    if (!this.createTransport || this.disposed) return;
    this.transport.terminate();
    this.assetIds.clear();
    this.assetBytes = 0;
    this.transport = this.createTransport();
    this.lost = false;
    this.listen(this.transport);
  }

  /** Every job on a worker that is going away ends with it. */
  private rejectPending(error: Error): void {
    this.activeRender = null;
    for (const [jobId, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      this.pending.delete(jobId);
      p.reject(error);
    }
  }

  /** Wait for the next request before trying again: a worker whose files are
   * missing fails at once, so replacing it here would loop. */
  private loseTransport(): void {
    if (!this.createTransport || this.disposed) return;
    this.lost = true;
    this.transport.terminate();
    this.rejectPending(new Error(COMPILER_LOST_MESSAGE));
    this.drainRender();
  }

  private settle(jobId: number): Pending | undefined {
    const p = this.pending.get(jobId);
    if (!p) return undefined;
    if (p.timer) clearTimeout(p.timer);
    this.pending.delete(jobId);
    return p;
  }

  private receive(msg: WorkerResponse): void {
    if (msg.type === "ready" || msg.type === "init_progress") return;
    if (msg.type === "init_error") return this.loseTransport();
    if (msg.type === "render_result" && msg.sourceMapPending) {
      const current = this.pending.get(msg.jobId);
      current?.resolve(msg.result);
      // Give a newer edit one frame to cancel optional work after painting.
      if (current && !current.cancelled) setTimeout(() => {
        if (this.pending.get(msg.jobId) !== current || current.cancelled) return;
        this.transport.post({ type: this.queuedRender ? "cancel" : "navigate", jobId: msg.jobId });
      }, 24);
      return; // physical job/watchdog stays live until metadata is delivered
    }
    const p = this.settle(msg.jobId);
    if (this.activeRender === msg.jobId) {
      this.activeRender = null;
      this.drainRender();
    }
    if (!p) return; // superseded, cancelled, or already timed out — ignore
    if (msg.type === "source_map_result") {
      if (!p.cancelled) p.onSourceMap?.(msg.sourceMap);
      return;
    }
    if (msg.type === "error") p.reject(new Error(msg.message));
    else p.resolve(msg.result);
  }

  private submit<T>(
    make: (jobId: number) => CompileRequest,
    onSourceMap?: (map: PreviewSourceMap | null) => void,
  ): Promise<T> {
    const jobId = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      if (this.lost) this.respawn();
      const entry: Pending = {
        resolve: resolve as (v: unknown) => void,
        reject,
        ...(onSourceMap ? { onSourceMap } : {}),
      };
      if (this.timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          // Still pending? (Not already settled by a result/cancel/sibling drain.)
          if (!this.pending.has(jobId)) return;
          if (this.createTransport) {
            // The worker is wedged on a sync WASM compile a `cancel` can't
            // preempt. Terminating it aborts EVERY job running on it — so drain
            // all pending entries (clearing their now-defunct timers so a stale
            // one can't later terminate the fresh worker), then respawn once. The
            // timed-out job rejects with CompileTimeoutError; its siblings were
            // aborted by the teardown, so they reject with CompileCancelledError.
            this.settle(jobId);
            this.rejectPending(new CompileCancelledError());
            this.respawn();
            reject(new CompileTimeoutError(this.timeoutMs));
            this.drainRender();
          } else if (this.settle(jobId)) {
            // No factory: best-effort cancel, single worker kept.
            this.transport.post({ type: "cancel", jobId });
            if (this.activeRender === jobId) this.activeRender = null;
            reject(new CompileTimeoutError(this.timeoutMs));
            this.drainRender();
          }
        }, this.timeoutMs);
      }
      this.pending.set(jobId, entry);
      const request = make(jobId);
      if (this.cacheBinaryAssets) {
        const binaries = typeof request.input === "string" ? [] : request.input.binaryFiles ?? [];
        const live = new Set(binaries.map(({bytes}) => bytes));
        const releaseAssets: number[] = [];
        for (const [bytes, id] of this.assetIds) {
          if (live.has(bytes)) continue;
          this.assetIds.delete(bytes);
          this.assetBytes -= bytes.byteLength;
          releaseAssets.push(id);
        }
        if (releaseAssets.length) request.releaseAssets = releaseAssets;
        if (binaries.length && typeof request.input !== "string") {
          const newAssets: Array<{ id: number; bytes: Uint8Array }> = [];
          // Negative IDs live for this job only. Aliases share one transfer.
          const once = new Map<Uint8Array, number>();
          const assetRefs = binaries.map(({ path, bytes }) => {
            let id = this.assetIds.get(bytes) ?? once.get(bytes);
            if (id === undefined) {
              if (this.assetBytes + bytes.byteLength <= 64 * 1024 * 1024) {
                id = ++this.nextAssetId;
                this.assetIds.set(bytes, id);
                this.assetBytes += bytes.byteLength;
              } else {
                id = -1 - once.size;
                once.set(bytes, id);
              }
              newAssets.push({ id, bytes });
            }
            return { path, id };
          });
          const { binaryFiles: _binaries, ...textInput } = request.input;
          this.transport.post({ ...request, input: textInput, assetRefs, newAssets });
          return;
        }
      }
      this.transport.post(request);
    });
  }

  check(input: CompileInput): Promise<CheckResult> {
    return this.submit((jobId) => ({ type: "check", jobId, input }));
  }
  render(
    input: CompileInput,
    opts?: {
      sourceMap?: boolean;
      onSourceMap?: (map: PreviewSourceMap | null) => void;
    },
  ): Promise<RenderResult> {
    if (this.disposed) return Promise.reject(new CompileCancelledError());
    if (this.activeRender === null) return this.startRender(input, opts);
    if (this.pending.get(this.activeRender)?.onSourceMap)
      this.transport.post({ type: "cancel", jobId: this.activeRender });
    // Keep at most one waiting render. An active sync compile cannot be stopped
    // without reloading WASM, so retain its physical watchdog through supersedes.
    this.queuedRender?.reject(new CompileCancelledError());
    return new Promise<RenderResult>((resolve, reject) => {
      this.queuedRender = { input, ...(opts ? { opts } : {}), resolve, reject };
    });
  }

  export(input: CompileInput): Promise<ExportResult> {
    return this.submit((jobId) => ({ type: "export", jobId, input }));
  }

  cancel(): void {
    const hadInFlight = this.pending.size > 0;
    this.queuedRender?.reject(new CompileCancelledError());
    this.queuedRender = null;
    for (const [jobId, p] of this.pending) {
      p.reject(new CompileCancelledError());
      if (
        jobId === this.activeRender &&
        !this.respawnOnCancel &&
        !this.disposed
      ) {
        if (!p.cancelled && p.onSourceMap) this.transport.post({ type: "cancel", jobId });
        p.cancelled = true;
        continue; // keep the physical completion/watchdog, not the consumer promise
      }
      if (p.timer) clearTimeout(p.timer);
      this.transport.post({ type: "cancel", jobId });
      this.pending.delete(jobId);
    }
    if (this.respawnOnCancel || this.disposed) this.activeRender = null;
    // An abandoned job may have left the worker mid-compile (a stale preview the
    // user superseded). With a factory AND opt-in, respawn so the wedged job
    // can't queue ahead of the next compile; by default (live preview) we keep
    // the worker so a normal supersede doesn't churn it / reload WASM. The
    // timeout path always respawns a genuinely wedged worker regardless.
    if (hadInFlight && this.createTransport && this.respawnOnCancel)
      this.respawn();
  }

  dispose(): void {
    // Set first so cancel()'s respawn is a no-op — we kill the worker for good.
    this.disposed = true;
    this.assetIds.clear();
    this.cancel();
    this.transport.terminate();
  }
}
