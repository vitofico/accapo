# Server-side compile (`apps/compile`)

> Optional. The browser compiles Typst in a Web Worker by default; this service
> exists for **trusted Universe package access** (`#import "@preview/…"`) and
> heavier projects. Design: [ADR-0015](decisions/ADR-0015-server-side-compile.md)
> (architecture) + [ADR-0016](decisions/ADR-0016-registry-fetch-security.md)
> (fetch/extract security). For the end-to-end catalog → manifest → runtime story,
> see [How the Typst Universe is connected](UNIVERSE_INTEGRATION.md).

## What it is

A thin Hono service that runs `@galley/compiler`'s `TypstEngine` in Node and
answers the same `check` / `render` / `export` contract the browser worker does,
over HTTP. The browser can point a `RemoteCompilerClient` at it instead of the
worker — same `Compiler` interface, so preview / agent / diff are unchanged.

```
POST /compile   { op: "check"|"render"|"export", input: <source string | ProjectInput> }
                → CheckResult | RenderResult | ExportResultWire   (PDF base64)
                → 503 { error, code: "timeout" | "fault" }   (stopped or crashed)
                → 503 { error } + Retry-After                (busy or draining)
GET  /healthz   → { ok: true }
```

## Configuration (env)

| Var                        | Required                               | Meaning                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                     | no (default `3001`)                    | Listen port.                                                                                                                                                                                                                                                                                                                                                                              |
| `ALLOWED_ORIGINS`          | no                                     | Comma-separated CORS allowlist (the web app origin). Empty = same-origin only.                                                                                                                                                                                                                                                                                                            |
| `GALLEY_COMPILE_ISOLATION` | no (default `worker`)                  | `worker` (the default, incl. when unset) runs each compile in a terminable `worker_thread` with a hard timeout — a runaway compile → 503, service stays up. `inline` runs WASM on the event loop as an explicit opt-out. Registry packages also work inside terminable workers. Any other value **fails loud** at startup. `GALLEY_COMPILE_TIMEOUT_MS` (default 20000) tunes the timeout. |
| `REGISTRY_BASE_URL`        | no                                     | Opt in to Universe package resolution. **Unset → packages fail closed** (the default; `@preview` imports error, no network). Must be `https://` (or `http://` loopback for tests). Registry configuration is copied only from the trusted parent into each worker.                                                                                                                        |
| `REGISTRY_INTEGRITY_FILE`  | **yes, if `REGISTRY_BASE_URL` is set** | Path to the integrity manifest. **No hash → no fetch** (ADR-0016).                                                                                                                                                                                                                                                                                                                        |

### Integrity manifest

JSON mapping each pinned package to its expected artifact hash + size:

```json
{
  "@preview/cetz:0.2.0": { "sha256": "<hex>", "size": 123456 }
}
```

A package the document imports but the manifest doesn't pin **cannot be fetched**
— it simply won't resolve, so the compile fails closed for that import. Generate
this manifest in a controlled mirroring/packaging step you run and review; the
same file works against the offline test fixture.

#### Generating the manifest from the real Universe

`build:manifest` produces this file from a curated, version-pinned catalog by
snapshotting each artifact from the live registry — fetched through the **same**
audited edge the runtime uses (`fetchRegistryArtifact`: https/loopback-only, no
redirects, compressed cap, abort timeout) and validated through
`gunzip → strict-untar → resolvePackagePaths` **before** its observed hash is
recorded. Anything that fails any step is omitted (printed as `SKIP`), never
hashed-as-garbage:

```bash
# Edit apps/compile/universe-catalog.json to pin the @preview/name:version set you trust.
REGISTRY_BASE_URL=https://packages.typst.org \
  pnpm --filter @galley/compile build:manifest \
  apps/compile/universe-catalog.json ./packages.lock.json
```

Hashes are frozen at snapshot time, so a later upstream change to a pinned version
is **rejected** at compile (size/hash mismatch). Treat the output as a reviewed
supply-chain artifact: **commit it, diff hash changes, and don't auto-refresh it
from live responses without review.** The catalog only lists what you trust;
nothing trusts the whole index.

## Input caps (built in)

The handler rejects oversized requests with **413** before compiling
(`DEFAULT_COMPILE_LIMITS`: 8 MB request, 256 files, 2 MB/file, 8 MB total). Fetch

- extract enforce their own caps (compressed/decompressed size, file count, per-
  file bytes) and a strict archive parser (regular files only; checksum-verified;
  rejects symlink/hardlink/device, GNU/PAX, base-256, truncation, trailing garbage).

## Deployment sandboxing checklist

A Typst **compile** has no filesystem / process / network access from within, so
the residual risks are the package **fetch** (handled in-app: fixed host, no
redirects, required integrity, caps) and compile/CPU **exhaustion**. _Killing_ a
runaway compile (e.g. an infinite loop) is **not** something the in-process JS
service can do — a JS timeout can't preempt synchronous WASM. Enforce it at the
deployment layer:

- **Resource limits** on the container: CPU quota, memory limit (OOM-kills a
  runaway), and a **PID limit**. A wedged compile is then reclaimed by the platform,
  not the app. (The browser client already times out, so callers never hang.)
- **Read-only root filesystem** + a small tmpfs if needed. The service writes
  nothing to disk (packages live in memory).
- **`no-new-privileges`**, **drop all Linux capabilities**, non-root user.
- **Egress allow-list**: permit outbound only to the configured registry host
  (and only when `REGISTRY_BASE_URL` is set). This is the real defense against a
  hostile/compromised base URL resolving to internal infrastructure (DNS
  rebinding) — the app rejects userinfo / non-loopback http, but network-level
  egress control is the backstop.
- **Multi-tenant?** Don't share one process across tenants for untrusted input.
  Isolate per tenant (separate container / gVisor / a terminable worker pool).
  Single-tenant self-host is the supported default; public multi-tenant compile is
  out of scope until an isolation substrate is chosen (ADR-0015).
- **Logging**: the service returns generic failures and logs only canonical
  package IDs + reason codes + byte counts — never document/response bodies, URLs
  with credentials, or secrets. A failed compile logs its operation, reason
  (`timeout`, `fault` or `error`), duration and input size. A package the document
  needs but the service could not use logs its ID and why; the author only sees
  "package not found".

## Running locally

```bash
pnpm --filter @galley/compile start          # packages fail closed (no registry); worker isolation (default)
# With Universe resolution — fetch and compile share the terminable worker's timeout:
PORT=3001 ALLOWED_ORIGINS=http://localhost:5173 \
  GALLEY_COMPILE_ISOLATION=worker \
  REGISTRY_BASE_URL=https://packages.typst.org \
  REGISTRY_INTEGRITY_FILE=./packages.lock.json \
  pnpm --filter @galley/compile start
```

The checked-in `deploy/k8s/catalogs/vivid-cv.json` pins vivid-cv 0.1.1 and
fontawesome 0.6.1. Its companion integrity map was generated through the same
bounded fetch/archive/source validation as runtime. Mount that map using the
registry component's documented ConfigMap workflow when enabling this catalog;
missing versions continue to fail closed.

## Cancellation, capacity and measurements

In worker mode the parent compiles the installed compiler and renderer
modules once before the startup probe. It passes both through Node's
structured clone to every request worker. Only compiled code is reused.
Workers instantiate private memory and load fonts and project data inside
the thread. The same isolation holds after a timeout and for registry jobs.
The HTTP protocol has no field for supplying WASM code.

An aborted HTTP request passes its signal to the isolated job. Its worker is
terminated before that request releases capacity. Inline synchronous WASM cannot
be preempted by this signal. The remote browser client retries only explicit
capacity responses carrying `503 Retry-After`, with a bounded positive-jitter
backoff covered by the same timeout and cancellation signal; permanent input and
unclassified availability failures are not retried automatically.

When `GALLEY_METRICS_TOKEN` is configured, operator-authenticated `GET /metrics`
returns aggregate admission/completion/failure/cancellation counters, active jobs
and fixed latency buckets. `failures` splits the failures by the same reasons as
the log. Send `Authorization: Bearer <operator token>`. There
are no document, project, path or source labels, and no metrics route is registered
by default. Draining makes readiness fail and refuses new compiles while existing
work can finish.

A parent-owned validated package artifact LRU coalesces misses and keys entries by
registry, package/version, expected digest and validation limits. Only fully
validated files enter it. Production per-request workers use typed requests carrying
package identity, never registry URLs or limits, and independently validate the
returned file paths. The cache is bounded to 32 MiB including file/path accounting,
128 entries and eight concurrent distinct misses; excess misses get retryable
capacity responses rather than an unbounded queue. Each worker may have only one
package request pending and at most 64 per compile. Existing compile concurrency
and hard timeouts remain in effect. Admission slots are released after a worker
has been reaped. The cache survives worker turnover within one service process;
it is not durable across service restarts or shared across replicas. Cancellation
may leave an already-started coalesced artifact fetch running until its bounded
fetch deadline, allowing other active jobs to reuse it. A failed fetch is
remembered for 30 seconds, so a slow or unreachable registry does not hold up every
compile that needs the package.

The remote render callback `onBusyChange` exposes retry attempts and backoff delay;
the workspace shows “Server busy — retrying…” until completion, error or cancellation.
Run `PACKAGE_CACHE_COMPILES=100` for the opt-in fresh-worker cache acceptance;
normal unit runs use three compiles. The real disconnect fixture uses an ephemeral
loopback HTTP server and a real isolated compiler worker.
