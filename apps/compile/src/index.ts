/**
 * @galley/compile — the optional server-side Typst compile service (ADR-0015).
 *
 * A thin Hono app: `POST /compile` runs one operation (check/render/export) over
 * one `CompileInput` against an injected backend (the Node `TypstEngine`), and
 * returns the same result shapes the in-browser worker produces — so the browser
 * can swap a `RemoteCompilerClient` for its Web Worker behind the SAME `Compiler`
 * interface (slice 2). PDF bytes are base64-encoded on the way out.
 *
 * The backend is INJECTED so the handler is unit-testable with a fake. Request
 * validation here is the first line of defense; size/resource caps (CompileLimits)
 * and an in-flight CONCURRENCY cap (maxConcurrentCompiles → 503 Retry-After when
 * full) bound memory/CPU. Killing a runaway WASM compile is a separate concern
 * handled by the isolated worker-thread backend.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { bytesToBase64 } from "@galley/compiler";
import { decodeCompileInput } from "./compile-input-wire.js";
import { RegistryBusyError } from "./registry-resolver.js";
import { CompileUnavailableError } from "./isolated-backend.js";
import type {
  CheckResult,
  CompileInput,
  CompileServiceRequest,
  ExportResult,
  ExportResultWire,
  RenderResult,
} from "@galley/shared";

/** What the service needs from a compiler — the engine satisfies this structurally. */
export interface CompileJobOptions {
  signal?: AbortSignal;
  sourceMap?: boolean;
}

export interface CompileBackend {
  check(input: CompileInput, options?: CompileJobOptions): Promise<CheckResult>;
  render(
    input: CompileInput,
    options?: CompileJobOptions,
  ): Promise<RenderResult>;
  export(
    input: CompileInput,
    options?: CompileJobOptions,
  ): Promise<ExportResult>;
}

/**
 * DoS guard: cap the size + shape of an untrusted compile request (ADR-0015 §4,
 * "build now: request/output caps"). These bound memory + parse cost; *killing* a
 * runaway WASM compile is a separate concern that needs worker-thread / container
 * isolation, deferred to deployment (see ADR-0015 + STATUS slice 4).
 */
export interface CompileLimits {
  /** Max raw request body bytes (rejected before JSON.parse). */
  maxRequestBytes: number;
  /** Max files in a ProjectInput. */
  maxFiles: number;
  /** Max bytes for any single file's text (and for a single-file source). */
  maxFileBytes: number;
  /** Max total source bytes across a project. */
  maxTotalBytes: number;
}

export const DEFAULT_COMPILE_LIMITS: CompileLimits = {
  maxRequestBytes: 8 * 1024 * 1024,
  maxFiles: 256,
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
};

/**
 * Default ceiling on compiles running CONCURRENTLY (SEC: /compile DoS). Since the
 * 2026-07 flip the default backend is terminable worker isolation
 * (`GALLEY_COMPILE_ISOLATION` unset = worker). Each isolated request runs a
 * fresh worker with private WASM memory even though it shares compiled code.
 * Both isolation modes need a bound on concurrent documents to limit memory.
 * ~2–4 × replica CPU is the recommended range; 4 is a safe single-replica
 * default. Tune via `maxConcurrentCompiles`.
 */
export const DEFAULT_MAX_CONCURRENT_COMPILES = 4;

/**
 * Parse the `GALLEY_COMPILE_MAX_CONCURRENCY` env var into a concurrency cap, or
 * `undefined` when unset (caller then uses `DEFAULT_MAX_CONCURRENT_COMPILES`).
 *
 * THROWS on an invalid value rather than falling through to the default — a
 * silent fallthrough on a typo (`"4 "`, `"four"`, `"0"`) would hide a
 * misconfigured cap. Mirrors `parseIsolationTimeoutMs`: a clean positive integer
 * only, failing loud at startup.
 */
export function parseMaxConcurrentCompiles(
  raw: string | undefined,
): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const trimmed = raw.trim();
  const n = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : NaN;
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(
      `GALLEY_COMPILE_MAX_CONCURRENCY must be a positive integer; got "${raw}"`,
    );
  }
  return n;
}

export interface CompileAppOptions {
  backend: CompileBackend;
  isDraining?: () => boolean;
  /** Operator-only aggregate metrics; no route is registered when absent. */
  metricsToken?: string;
  /** Browser origins allowed by CORS (the web app). Empty = same-origin only. */
  allowedOrigins?: string[];
  /** Request size/shape caps (defaults to `DEFAULT_COMPILE_LIMITS`). */
  limits?: Partial<CompileLimits>;
  /**
   * Backend READINESS probe for `/readyz` (L7-OPS4): resolves `true` when the
   * backend can complete a compile, `false` when it can't. Distinct from
   * `/healthz` (process liveness). When omitted, `/readyz` reports ready (the
   * unit harness and any deployment that doesn't wire a probe are unchanged).
   * Wire `createCachedReadiness(backend)` in production.
   */
  checkReadiness?: () => Promise<boolean>;
  /** Use the same admission cap for user jobs and synthetic backend checks. */
  syntheticReadiness?: boolean;
  /**
   * Max compiles allowed to run CONCURRENTLY before the service sheds load with
   * `503 Retry-After` (SEC: /compile DoS). Defaults to
   * `DEFAULT_MAX_CONCURRENT_COMPILES`. Set ~2–4 × the replica's CPU count.
   */
  maxConcurrentCompiles?: number;
}

/**
 * A cached backend-readiness probe for `/readyz` (L7-OPS4). It runs a SYNTHETIC
 * trivial compile (a `check` of an empty document) at most once per `ttlMs` and
 * caches the verdict.
 *
 * Why synthetic + cached, not "deepen /healthz":
 *   - Probing with OUR OWN trivial input (never a user's document) means one
 *     user's runaway/huge compile can't flip readiness — exactly the failure
 *     mode that got the earlier "/healthz reflects backend health" attempt
 *     reverted (a single bad input must not report the process dead).
 *   - A wedged/faulted backend surfaces as the probe REJECTING (the isolated
 *     backend maps a per-compile timeout to `CompileUnavailableError`) or the
 *     soft `timeoutMs` firing → `ready:false` → the HTTP layer returns 503.
 *   - The TTL bounds probe cost (one trivial compile per window) so a tight
 *     k8s `periodSeconds` can't storm the backend.
 *
 * `/healthz` stays pure liveness; `/readyz` is the readiness signal an
 * orchestrator/load-balancer should gate traffic on.
 */
export function createCachedReadiness(
  backend: CompileBackend,
  opts: { ttlMs?: number; timeoutMs?: number } = {},
): () => Promise<boolean> {
  // Idle failure detection target: 30s cache + 10s polling + 5s deadline.
  const ttlMs = opts.ttlMs ?? 30_000;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  let cached: { at: number; ready: boolean } | null = null;
  let inflight: Promise<boolean> | null = null;

  const probe = async (): Promise<boolean> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => {
            controller.abort();
            reject(new Error(`readiness probe timed out after ${timeoutMs}ms`));
          },
          timeoutMs,
        );
        timer.unref?.();
      });
      // The probe input is a fixed empty source — never user-controlled. Success
      // = the backend completed a compile (diagnostics don't matter); a throw =
      // the backend is unavailable.
      await Promise.race([backend.check("", {signal: controller.signal}), timeout]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return async () => {
    const now = Date.now();
    if (cached && now - cached.at < ttlMs) return cached.ready;
    // Coalesce concurrent callers onto a single in-flight probe.
    if (!inflight) {
      inflight = probe().then((ready) => {
        cached = { at: Date.now(), ready };
        inflight = null;
        return ready;
      });
    }
    return inflight;
  };
}

const OPS = new Set(["check", "render", "export"]);

/** Validate before the backend sees any untrusted input. */
function parseRequest(
  body: unknown,
  limits: CompileLimits,
):
  | { req: { op: CompileServiceRequest["op"]; input: CompileInput } }
  | { error: string; status: 400 | 413 } {
  if (typeof body !== "object" || body === null)
    return { error: "body must be a JSON object", status: 400 };
  const { op, input } = body as Record<string, unknown>;
  if (typeof op !== "string" || !OPS.has(op))
    return { error: "op must be one of check|render|export", status: 400 };
  const decoded = decodeCompileInput(input, limits);
  if ("error" in decoded) return decoded;
  return {
    req: { op: op as CompileServiceRequest["op"], input: decoded.input },
  };
}

export function createCompileApp(options: CompileAppOptions): Hono {
  const { backend, allowedOrigins = [] } = options;
  const limits: CompileLimits = {
    ...DEFAULT_COMPILE_LIMITS,
    ...options.limits,
  };
  const maxConcurrent = Math.max(
    1,
    options.maxConcurrentCompiles ?? DEFAULT_MAX_CONCURRENT_COMPILES,
  );
  // In-flight compile counter for the concurrency cap (SEC: /compile DoS). The
  // check-then-increment below has no `await` between the test and the bump, so
  // it is atomic on the single JS thread — no lock needed.
  let inFlight = 0;
  const metrics = {
    syntheticStarts: 0,
    syntheticProcessCpuMicros: 0,
    syntheticBusy: 0,
    admitted: 0,
    completed: 0,
    failed: 0,
    /** `failed` by cause: killed at the time limit, worker crash, internal error. */
    failures: { timeout: 0, fault: 0, error: 0 },
    cancelled: 0,
    rejected: 0,
    totalDurationMs: 0,
    maxDurationMs: 0,
    latencyBuckets: [0, 0, 0, 0, 0],
  };
  const app = new Hono();
  const checkReadiness = options.checkReadiness ?? (options.syntheticReadiness
    ? createCachedReadiness({
        render: backend.render.bind(backend),
        export: backend.export.bind(backend),
        async check(input, job) {
          inFlight++;
          metrics.syntheticStarts++;
          const started = process.cpuUsage();
          try { return await backend.check(input, job); }
          finally {
            // This process-wide counter includes any overlapping user work.
            const cpu = process.cpuUsage(started);
            metrics.syntheticProcessCpuMicros += cpu.user + cpu.system;
            inFlight--;
          }
        },
      })
    : undefined);
  let lastReady = true; // isolated backend already passed the startup check
  if (options.metricsToken) {
    app.get("/metrics", (c) => {
      if (c.req.header("authorization") !== `Bearer ${options.metricsToken}`)
        return c.json({ error: "unauthorized" }, 401);
      c.header("Cache-Control", "no-store");
      return c.json({
        ...metrics,
        active: inFlight,
        maxConcurrent,
        latencyBucketUpperBoundsMs: [100, 500, 1000, 5000, null],
      });
    });
  }

  app.use(
    "*",
    cors({
      origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["content-type"],
      exposeHeaders: ["Retry-After"],
      maxAge: 600,
    }),
  );

  // /healthz is a process-LIVENESS probe: 200 while the server is up and able to
  // answer, independent of whether any single compile is failing. (A killed
  // runaway compile returns 503 on /compile but must NOT make the service report
  // itself dead — see isolated-backend.test.ts.) A backend-READINESS probe that
  // reflects compile health belongs on a separate /readyz endpoint — see the
  // production-readiness audit's L7-OPS4 follow-up; deepening /healthz conflates
  // liveness with readiness and would flap a healthy process on one bad input.
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/compile", (c) => c.json({limits}));

  // /readyz is the backend-READINESS probe (L7-OPS4): it reflects whether the
  // backend can actually complete a compile, via a cached synthetic probe (see
  // createCachedReadiness). 503 when not ready so an orchestrator/load-balancer
  // stops routing traffic, while /healthz keeps the pod alive. With no probe
  // wired, it reports ready (contract-preserving default).
  app.get("/readyz", async (c) => {
    if (options.isDraining?.()) return c.json({ ready: false }, 503);
    if (!checkReadiness) return c.json({ ready: true });
    if (options.syntheticReadiness && inFlight >= maxConcurrent) {
      metrics.syntheticBusy++;
      return c.json({ready:lastReady, busy:true}, lastReady ? 200 : 503);
    }
    const ready = await checkReadiness();
    lastReady = ready;
    return ready ? c.json({ ready: true }) : c.json({ ready: false }, 503);
  });

  app.post("/compile", bodyLimit({
    maxSize: limits.maxRequestBytes,
    onError: (c) => c.json({ error: "request too large" }, 413),
  }), async (c) => {
    if (options.isDraining?.()) {
      metrics.rejected++;
      c.header("Retry-After", "1");
      return c.json({ error: "server draining" }, 503);
    }
    let raw: string;
    try {
      raw = await c.req.text();
    } catch {
      return c.json({ error: "could not read body" }, 400);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }
    const parsed = parseRequest(body, limits);
    if ("error" in parsed)
      return c.json({ error: parsed.error }, parsed.status);

    const { op, input } = parsed.req;

    // Concurrency cap (SEC: /compile DoS). Every compile does WASM work — in a
    // fresh worker_thread under the default backend (worker isolation), or inline
    // on the event loop when `GALLEY_COMPILE_ISOLATION=inline` is set. Without a
    // bound, a burst of slow documents exhausts memory and OOMKills the pod either
    // way. Shed load EARLY — reject with 503 +
    // Retry-After rather than queue unboundedly (a queue is itself a memory
    // sink). This mirrors the CompileUnavailableError→503 retry contract, so an
    // existing client already knows to back off and retry. Acquire the slot only
    // after the cheap validation above so a malformed request never holds one.
    if (inFlight >= maxConcurrent) {
      metrics.rejected++;
      c.header("Retry-After", "1");
      return c.json({ error: "server busy" }, 503);
    }
    inFlight++;
    metrics.admitted++;
    const started = performance.now();
    const jobOptions = { signal: c.req.raw.signal };
    try {
      if (op === "check") {
        const result = await backend.check(input, jobOptions);
        metrics.completed++;
        return c.json(result);
      }
      if (op === "render") {
        const result = await backend.render(input, jobOptions);
        metrics.completed++;
        return c.json(result);
      }
      const result = await backend.export(input, jobOptions);
      metrics.completed++;
      const wire: ExportResultWire = {
        ok: result.ok,
        diagnostics: result.diagnostics,
        pdfBase64: result.pdf === null ? null : bytesToBase64(result.pdf),
      };
      return c.json(wire);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        metrics.cancelled++;
        return c.json({ error: "compile cancelled" }, 408);
      }
      if (
        err instanceof RegistryBusyError ||
        (err instanceof CompileUnavailableError && err.reason === "capacity")
      ) {
        metrics.rejected++;
        c.header("Retry-After", "1");
        return c.json({ error: "server busy" }, 503);
      }
      const reason =
        err instanceof CompileUnavailableError && err.reason !== "capacity"
          ? err.reason
          : "error";
      metrics.failed++;
      metrics.failures[reason]++;
      // Never the error's message: it can quote the document.
      console.error(
        `[galley/compile] ${op} failed: reason=${reason} ms=${Math.round(performance.now() - started)} bytes=${Buffer.byteLength(raw)}`,
      );
      // A killed/faulted isolated worker (timeout or thread crash) is an
      // availability failure, not a bad document → 503 so clients can retry while
      // the service stays up. Everything else is an opaque 500 (never leak the
      // document body or a stack into the response).
      if (err instanceof CompileUnavailableError) {
        return c.json({ error: "compile unavailable", code: reason }, 503);
      }
      return c.json({ error: "compile failed" }, 500);
    } finally {
      // Release the slot whether the compile resolved, threw, or the worker was
      // killed — otherwise a faulting backend would permanently leak capacity.
      inFlight--;
      const duration = performance.now() - started;
      metrics.totalDurationMs += duration;
      metrics.maxDurationMs = Math.max(metrics.maxDurationMs, duration);
      const bucket = [100, 500, 1000, 5000].findIndex(
        (upper) => duration <= upper,
      );
      metrics.latencyBuckets[bucket < 0 ? 4 : bucket]!++;
    }
  });

  return app;
}
