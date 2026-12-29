/**
 * `RemoteCompilerClient` — the `Compiler` interface (check/render/export/cancel)
 * implemented over HTTP against the optional `apps/compile` service (roadmap #3,
 * ADR-0015), instead of the in-browser Web Worker. The app chooses one behind the
 * `?serverCompile=1` flag; everything downstream (preview, agent loop, diff) is
 * unchanged because both satisfy the same `Compiler`.
 *
 * `fetch` is injected (defaults to the global), so the full round-trip — including
 * cancellation and timeout — is unit-testable offline with a fake fetch, no real
 * server. Cancellation aborts the in-flight HTTP request(s) via `AbortController`,
 * mirroring the worker client's stale-job cancellation.
 */

import type {
  CheckResult,
  CompileInput,
  CompileOp,
  ExportResult,
  ExportResultWire,
  RenderResult,
} from "@galley/shared";
import type { Compiler } from "./compiler-client.js";
import {
  CompileCancelledError,
  CompileTimeoutError,
} from "./compiler-client.js";
import { base64ToBytes } from "./base64.js";
import { encodeCompileInput, preflightCompile, readServerLimits, type ServerLimits } from "./compile-wire.js";

export interface RemoteCompilerOptions {
  /** The compile service endpoint (a single POST handler). */
  url: string;
  /** Injectable fetch (tests pass a fake); defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Per-request timeout; a slow compile rejects with `CompileTimeoutError`. 0 disables. */
  timeoutMs?: number;
  /** Retry only explicit capacity responses carrying Retry-After. */
  maxBusyRetries?: number;
  discoverLimits?: boolean;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** What went wrong at the server, in words, with the next step. */
export const REMOTE_COMPILE_MESSAGES = {
  timeout:
    "The compile server stopped this document because it took too long. Shorten it or look for an endless loop, then try again.",
  fault:
    "The compile server had a fault while working on this document. Try again. If it keeps failing, contact whoever runs the server.",
  busy: "The compile server is busy. Wait a moment, then try again.",
  tooLarge:
    "The project is too large for the compile server. Remove or shrink its largest files, then try again.",
  unreachable:
    "The compile server could not be reached. Check your connection, then try again.",
  failed:
    "The compile server could not process this project. Try again. If it keeps failing, contact whoever runs the server.",
} as const;

async function failureMessage(res: Response): Promise<string> {
  if (res.status === 413) return REMOTE_COMPILE_MESSAGES.tooLarge;
  if (res.status !== 503) return REMOTE_COMPILE_MESSAGES.failed;
  if (res.headers.has("Retry-After")) return REMOTE_COMPILE_MESSAGES.busy;
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
  return body?.code === "timeout"
    ? REMOTE_COMPILE_MESSAGES.timeout
    : REMOTE_COMPILE_MESSAGES.fault;
}

export class RemoteCompilerClient implements Compiler {
  private readonly url: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBusyRetries: number;
  private readonly inflight = new Set<AbortController>();
  private discover: boolean;
  private limits: ServerLimits | undefined;

  constructor(options: RemoteCompilerOptions) {
    this.url = options.url;
    this.discover = options.discoverLimits === true;
    // Bind the default to globalThis: the browser's `fetch` throws "Illegal
    // invocation" if called as a method (`this` would be this client). An injected
    // fetch (tests) is used as-is.
    this.doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBusyRetries = Math.max(0, Math.min(5, options.maxBusyRetries ?? 3));
  }

  private async post<T>(
    op: CompileOp,
    input: CompileInput,
    onBusyChange?: (
      status: { attempt: number; delayMs: number } | null,
    ) => void,
  ): Promise<T> {
    const controller = new AbortController();
    this.inflight.add(controller);
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (this.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.timeoutMs);
    }
    try {
      if (this.discover) {
        try {
          const response = await this.doFetch(this.url,{method:"GET",signal:controller.signal,redirect:"error"});
          if (response.ok) this.limits = readServerLimits(await response.json());
          this.discover = false;
        } catch {
          // Legacy deployments may expose only POST. Their own limits remain authoritative.
          controller.signal.throwIfAborted();
        }
      }
      if (this.limits) preflightCompile(op,input,this.limits);
      const body = JSON.stringify({ op, input: encodeCompileInput(input) });
      for (let attempt = 0; ; attempt++) {
        if (controller.signal.aborted)
          throw new DOMException("aborted", "AbortError");
        const res = await this.doFetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: controller.signal,
        }).catch((error: unknown) => {
          // The outer handler tells our own abort apart from a network failure.
          if (controller.signal.aborted) throw error;
          throw new Error(REMOTE_COMPILE_MESSAGES.unreachable);
        });
        const retryAfter = res.headers.get("Retry-After");
        const seconds = retryAfter === null ? NaN : Number(retryAfter);
        if (
          res.status === 503 &&
          Number.isFinite(seconds) &&
          seconds >= 0 &&
          seconds <= 10 &&
          attempt < this.maxBusyRetries
        ) {
          await res.body?.cancel();
          const delayMs =
            Math.max(100, seconds * 1000) * (1 + Math.random() * 0.2);
          onBusyChange?.({ attempt: attempt + 1, delayMs });
          await abortableDelay(delayMs, controller.signal);
          continue;
        }
        if (!res.ok) throw new Error(await failureMessage(res));
        return (await res.json()) as T;
      }
    } catch (err) {
      // An abort surfaces as the fake/real fetch rejecting; map it to our errors.
      if (controller.signal.aborted) {
        throw timedOut
          ? new CompileTimeoutError(this.timeoutMs)
          : new CompileCancelledError();
      }
      throw err;
    } finally {
      onBusyChange?.(null);
      if (timer) clearTimeout(timer);
      this.inflight.delete(controller);
    }
  }

  check(input: CompileInput): Promise<CheckResult> {
    return this.post<CheckResult>("check", input);
  }

  render(
    input: CompileInput,
    opts?: Parameters<Compiler["render"]>[1],
  ): Promise<RenderResult> {
    return this.post<RenderResult>("render", input, opts?.onBusyChange);
  }

  async export(input: CompileInput): Promise<ExportResult> {
    const wire = await this.post<ExportResultWire>("export", input);
    return {
      ok: wire.ok,
      diagnostics: wire.diagnostics,
      pdf: wire.pdfBase64 === null ? null : base64ToBytes(wire.pdfBase64),
    };
  }

  cancel(): void {
    for (const controller of this.inflight) controller.abort();
    this.inflight.clear();
  }

  dispose(): void {
    this.cancel();
  }
}

/** The timeout and supersede signals cover backoff as well as network time. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new DOMException("aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
