# Compiler (`@galley/compiler`)

> typst.ts init, the Web Worker protocol, font strategy, diagnostics
> normalization, and the check/render/export split.

## Responsibility

Turn a Typst **source string** into one of three outputs:

- `check(source) → CheckResult` — diagnostics + page count. **Cheap; the agent
  loop's per-iteration call.**
- `render(source) → RenderResult` — SVG pages for the live preview.
- `export(source) → ExportResult` — PDF bytes for download.

Nothing else. No React, no app state, no document ownership. (ADR:
[`decisions/ADR-0001-browser-typst.md`](decisions/ADR-0001-browser-typst.md).)

## Why `check` is separate from `render`

The agent loop runs a compile **every iteration** but only needs diagnostics and
page count — it never looks at the rendered preview. Rendering SVG for every
agent iteration would waste work and slow the loop. So `check()` skips visual
output; `render()` is only invoked for the human.

## The Web Worker model

The browser WASM compile runs in a **Web Worker**. Live preview compiles and
agent `check()` compiles otherwise contend on the main thread and jank typing /
freeze the UI.

### Lifecycle

```
createCompiler(opts)
  └─ spawn Worker
  └─ stream compiler and renderer WASM while fetching local fonts
  └─ initialize the compiler with the ordered font set
  └─ resolve Compiler              ◄─ callers MUST show a loading state until here
```

> typst.ts needs its WASM module _and_ fonts loaded before the first compile —
> `createCompiler` resolves only when both are ready, and callers show a
> loading state until then.

The worker calls `WebAssembly.compileStreaming` when the browser supports it
and the response has type `application/wasm`. Other hosts keep the existing
byte loader. The ready handshake waits for both downloads and compiler
initialization. `ModuleSource` accepts bytes, a `CompiledModule` returned by
`compileWasm`, or a provider for either. The server uses this to share
compiled code between isolated workers.

`connectCompilerWorker` bounds the initial ready handshake by the same `timeoutMs`
budget as compile jobs (20 seconds by default; `0` disables it). A silent startup,
failed initialization, or failed initial message terminates that worker and rejects
the connection, allowing callers to leave loading or use their configured fallback.

### Message protocol

`main ⇄ worker`, request/response keyed by a job id
(`packages/compiler/src/worker-protocol.ts`). `input` is a `CompileInput`: a
bare source string or a multi-file `ProjectInput`.

| Request                                           | Response                           |
| ------------------------------------------------- | ---------------------------------- |
| `init { wasmUrl, rendererUrl, fontAssetPrefix? }` | `init_progress`…, then `ready` / `init_error` |
| `check { jobId, input }`                          | `check_result { jobId, result }`   |
| `render { jobId, input, sourceMap? }`             | `render_result { jobId, result }`  |
| `export { jobId, input }`                         | `export_result { jobId, result }`  |
| `cancel { jobId }`                                | (drops the job; no result emitted) |

- **Cancellation:** when newer input arrives, `cancel()` the stale job so the
  preview doesn't render an out-of-date document.
- **Timeout / hang:** a compile that exceeds its budget terminates and restarts
  the worker; the caller gets an error result.
- **Loading:** the first worker has no total limit. It fails after 30 s without a
  byte of its WASM or fonts, or at once if its script cannot load.
- **Lost worker:** a restarted worker that cannot load its files ends the waiting
  jobs. The next request starts another one.
- **Concurrency:** the worker processes one job at a time; the main thread is
  responsible for debouncing preview requests and for not interleaving a live
  render with an agent's scratch check in a way that confuses results (each call
  carries its own source, so results are pure functions of input).

## Diagnostics normalization

typst.ts surfaces structured diagnostics, but the exact shape is a typst.ts
implementation detail. `@galley/compiler` **normalizes** them into the
`Diagnostic` type (`@galley/shared/diagnostics.ts`):

- `severity`: `"error" | "warning"`.
- `message`: the compiler's human-readable text.
- `span`: normalized to `{ offset, endOffset, start:{line,col}, end:{line,col} }`
  with **1-based** line/column in **UTF-16** units (to match CodeMirror and JS
  strings). Offsets are canonical; line/column are derived.
- `hints`: compiler hints if present.

`@galley/compiler` also post-processes normalized diagnostics to **append a
human hint** when typst reports an image-decode failure. typst's raw message
(e.g. `"failed to parse image"`) does not say WHICH formats `image()` accepts —
the supported set is **PNG, JPEG, GIF, SVG**; PDF, EPS, TIFF, WebP and AVIF are
not decodable by `image()` and must be converted first. The hint is purely
additive (the original message is preserved) and lives in `diagnostics.ts`
(`enrichImageHint`).

> Typst spans are byte offsets into UTF-8; the mapping to JS string indices is
> the kind of thing that silently off-by-ones. The byte-offset → UTF-16
> line/column mapping lives in `offset-map.ts` and is pinned by focused tests.

## Font strategy

- **A small default font set is bundled** as local assets; fonts are **not**
  fetched from GitHub/CDN at runtime. Remote font fetches would add a network
  dependency that breaks the local-first promise and the first-compile latency.
- The WASM compiler asset ships locally too.

## Preview format

- **Live preview:** SVG pages (or canvas) from `render()`. SVG is crisp and
  cheap to update.
- **Export:** PDF bytes via `export()`, for download. (PNG export in the app
  rasterizes the rendered SVG; the compiler itself emits PDF.) PDF is never
  shown in the live preview — SVG is the interactive path, PDF is the artifact.

## Testing

- The agent package depends on an injected `AgentCompiler` (just `check`), so the
  agent loop is tested with a **fake compiler**.
- `@galley/compiler` itself gets focused tests for diagnostics normalization and
  the span/offset mapping (the parts most likely to be subtly wrong), plus a
  smoke test that a known-bad document yields the expected error and a known-good
  one yields a page count.

## Binary inputs over HTTP and project fonts

HTTP compile requests encode each binary as `{ path, base64 }`; the server
validates paths, duplicates, file counts and decoded byte sizes before allocating
bytes. Text-only requests retain their original shape. Numeric-key objects from
`JSON.stringify(Uint8Array)` are rejected. The existing 8 MiB raw request and
aggregate limits remain; per-file limits also cover decoded binaries.

Project `.otf`, `.ttf` and `.ttc` assets are registered as fonts as well as mapped
into the VFS. The compiler is rebuilt when that font set changes, retaining
bundled defaults and removing fonts from the previous project. Referencing an
unbundled system font can still produce a fallback warning.

Preview diagnostics are tagged with the current input/mode key. MCP browser
compile refuses while those diagnostics are stale. Transport failures become
visible diagnostics; an old SVG or a selected server route does not imply a
successful current compile.

## Bounded incremental preview delivery

When a local worker becomes ready, the editor schedules its first proof on
the next task. It waits 40 ms on an isolated edit. If another edit arrives
within 135 ms of the previous edit, or a previous proof is still pending,
it waits 135 ms after the newest edit. This groups bursts while keeping the
last good proof visible. Remote renders, including package routing, retain
their 250 ms debounce. In Auto mode a current local failure can still trigger
an immediate one-shot fallback. Superseded failures cannot trigger it.

When following the source cursor, the preview jumps directly to targets
more than two viewport heights away. Animating over hundreds of pages
would mount intermediate content and delay the visible result. Short moves
still respect the reduced-motion preference.

The first-party browser client keeps one physical render active and one replaceable
waiting render. Cancelling a consumer does not remove the active render's watchdog.
A timed-out worker is replaced and immutable asset registrations are discarded.
Workers serialize all engine jobs, including PDF exports, so navigation analysis
cannot inspect a VFS changed by another request.

Binary inputs use generation-scoped immutable byte identities: unchanged asset
arrays are registered once without detaching the UI buffers. The registry is
bounded to 64 MiB of distinct arrays. The client retires obsolete IDs with
`releaseAssets`. Negative IDs live for only the current request, so projects
larger than the budget can reuse a stable subset. Callers must retain the
existing immutable-byte contract.

A local render may pass `onSourceMap` with `sourceMap: true`. The complete SVG
result arrives first. The client sends a deferred `navigate` message for this job
or a `cancel` when superseded. The worker checks cancellation at phase boundaries.
The physical job remains leased until metadata finishes or the cancellation
is acknowledged. Ordinary render callers still receive a single full
result. The worker caches parsed text leaves for unchanged project files
and aligns them against each new proof. Extraction checks for cancellation
between files after 8 ms of work. Individual synchronous WASM calls cannot
be interrupted. SVG parsing reuses up to 512 local transforms per proof,
always composed with the current parent. Alignment remains heuristic.

Project compiles retain a manifest of mapped paths and content. With the same
manifest only changed sources/assets are remapped. Main/path/type changes,
removals and font rebuilds reset the entire shadow filesystem. Bare-string input
also resets it. These boundaries preserve cross-project stale-file isolation.

Controlled measurements live in `apps/compile/src/compile-paths.bench.test.ts`
(`BENCH=1`, optional `BENCH_SAMPLES` and `BENCH_OUTPUT`). Browser edit-to-proof is
an opt-in Playwright benchmark; its JS heap samples exclude worker WASM and full
browser-process RSS. No machine-dependent wall-clock assertion is in the unit gate.

Use `?proofProfile=baseline` to collect the latest `proof-sanitize`, `proof-slice`
and `proof-next-paint` measures. The last uses a frame boundary as an estimate.
`?proofProfile=fragments` trials a bounded cache of separately
sanitized page groups, invalidated on shared-definition changes. Uncertain
boundaries use the full sanitizer. Keep whole-document sanitization as the
default until 30, 100 and 300 page comparisons confirm parity and a lower p95.

## Evaluated document metadata

When a local render requests `sourceMap`, `PreviewSourceMap.document` optionally
carries evaluated heading text/levels and table cell/header/span data from the
exact compiled input. The vector operation compiles a paged snapshot. After delivering the proof,
the engine queries that same snapshot for headings and tables. It releases
the snapshot when navigation finishes or is cancelled. Checks and PDF exports
also release their snapshots deterministically, including when a callback
throws or rejects. No snapshot is reused across edits.
It does not inject source or change layout. Metadata is bounded to 2,000 headings,
200 tables and 5,000 cells per table and exposes a truncation flag. Query failures
leave the proof valid and retain the existing source-map fallback.

Query results do not expose source/page positions. The app associates evaluated
headings with rendered text and source-map entries only when the match is unique,
or a unique literal source heading identifies the body occurrence rather than a
generated contents entry. Missing or ambiguous destinations remain unavailable.
Implicit table cells and spans can form semantic HTML tables; explicitly positioned
or unsupported cell layouts use a labeled text fallback. Rendered paragraph order
and mathematical semantics are still best-effort.

Remote render options may supply `onBusyChange` to receive a bounded retry attempt
and delay, followed by `null` when the operation settles. The hook correlates
these callbacks with the current input and displays an explicit server-busy cue;
obsolete callbacks cannot change newer preview status.
