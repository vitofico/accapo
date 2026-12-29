# Doc-scale performance notes

Galley is local-first: a project lives as a Yjs CRDT, and its **update log grows as
the user edits**. `compactUpdates` (ADR-0018) collapses such a log back into one
snapshot. This note records (1) the benchmark tripwire that keeps doc-scale
performance from silently regressing, (2) the compaction ratio it measures, and
(3) where each log is bounded.

## Benchmark tripwire

`packages/collab/src/crdt-perf.bench.test.ts` is a **regression tripwire, not a
microbenchmark**. It runs in the normal unit gate (it is a `*.test.ts`, since the
repo uses no `vitest bench`). It asserts **structural properties over deterministic,
bounded scenarios** — byte sizes, counts, ratios, and round-trip equality — never
wall-clock milliseconds (CI machine speed varies, so absolute-time budgets flake).

| Scenario | Budget assertion | Rationale (why it can't flake) |
|---|---|---|
| **Compaction ratio** — N=2000 small sequential edits | `compactUpdates(log).length < sum(log)/3` | Raw log keeps every op frame (each insert is its own framed update); the snapshot keeps only reachable converged state. Measured raw ≈ 44 KB → snapshot ≈ 10 KB (≈4.4×). K=3 is a conservative floor below the measured ratio, so framing-constant drift between Yjs versions can't trip it. |
| **Round-trip correctness** (same scenario) | `restoreDoc(snapshot)` reproduces byte-identical text **and** an equal `encodeStateAsUpdate` to replaying the whole log | Pins **no data loss**: compaction is state-preserving. |
| **No super-linear blowup** — N vs 2N edits | larger snapshot `> smaller` **and** `< smaller * 3` | Contiguous appends converge to a near-linear snapshot; ≤3× for a 2× input absorbs CRDT bookkeeping/block-split overhead but trips on quadratic growth. Pure size ratio — no timing. |
| **Raw-log linearity** — N vs 2N edits | total raw bytes `< smaller * 2.5` | Catches a regression where each op frame grows with history (O(n²) total). |
| **CollabProject at scale** — 200 files | snapshot+restore byte-identical for every file; snapshot `< rawContent * 4` | All files share one `Y.Doc`; pins multi-file correctness + bounded size at scale. |
| **Project scaling** — 100 vs 200 files | larger snapshot `> smaller` and `< smaller * 3` | Multi-file doc layout stays ~linear in file count. |
| **Large single file** — one ~90 KB body | restores intact | Exercises the `Y.Text` large-string path. |

**Measured compaction ratio:** for 2000 small edits the compacted snapshot is
**≈4.4×** smaller than the concatenated raw log (raw ≈ 44 KB → snapshot ≈ 10 KB).
The assertion floor is a conservative 3×, so the test pins the concrete value of
running compaction without flaking on Yjs framing-constant drift. (The ratio is
"only" ~4× rather than huge because 2000 separate transactions leave per-block
structure in the snapshot; a long single-transaction edit run compacts far more.)

## Compaction policy

- **Browser drafts and projects** persist through `y-indexeddb`, which merges its
  own log at `PREFERRED_TRIM_SIZE`. Do not add a second policy there: it would
  touch the seed-once / server-authority persistence logic for no gain.
- **The sync server** appends every update to its room log (files or PostgreSQL)
  and folds it into one snapshot when the room closes. An open room also folds
  after `COMPACTION_MAX_LOG_ENTRIES` (512) appends, and under a storage quota when
  the log outgrows `GALLEY_SYNC_COMPACT_FLOOR_BYTES`. A fold by count alone is
  marked `routine`: a hosted store takes no history checkpoint for it, because
  each checkpoint prunes the oldest and frequent folding would evict saved
  versions. A checkpoint still follows once more new log than the floor, or than
  the content itself when that is larger, was written since the last one.
  The file store keeps the folded state as the newest entry of the log and then
  deletes the entries it holds, so another server that uses the same folder loses
  nothing it appended meanwhile. Earlier releases read such a log as it is.
- **The version store** holds materialized file trees per version, not CRDT
  updates, so there is no log to compact.

A new persisted CRDT log outside `y-indexeddb` needs the same bound. Extend the
tripwire above with that scenario.

## Startup and large-document measurements

These local comparisons use `fd0d6e9` as the baseline. Timings describe
synthetic workloads. The tests enforce output and operation counts so they
remain independent of processor speed.

### Cold web routes

Build both revisions with `pnpm --filter @galley/web build`. Open each path in
a fresh Chromium context with service workers blocked, wait for network idle
and check that the requested screen rendered. Sum the sizes of the distinct
requested JavaScript files, including workers, after gzip compression of
each file separately (Node `gzipSync`, default options). CSS, WASM, fonts,
offline installation and HTTP headers are excluded.

| Route | Baseline bytes | Optimized bytes | Reduction |
| --- | ---: | ---: | ---: |
| `/library` | 697,674 | 401,133 | 42.5% |
| `/settings` | 645,779 | 336,541 | 47.9% |
| `/?seed=1` | 907,598 | 744,385 | 18.0% |

Keep CodeMirror and its Yjs binding together, separate from the shared Yjs
runtime. Persisted editor settings need no editor runtime. The first provider
probe or model turn pays for the SDK download. The offline installer still
includes the lazy chunks. The model-loading test exercises cancellation during
that first download.

### Document and search workloads

| Operation | Baseline | Optimized |
| --- | ---: | ---: |
| Virtual window near page 16,000 of 16,384, after indexing | 16,003 coordinate reads | 17 coordinate reads |
| Outline of 2,500 headings | 184.3 ms | 1.53 ms |
| Selected excerpt from the same document | 21.1 ms | 4.92 ms |
| Search 30 files for an absent term | 32.4 ms | 3.93 ms |
| Search the same files for a common term | 41.6 ms | 17.55 ms |
| MCP semantic scoring, 48 passages with a 9,000-word vocabulary | 9.98 ms | 3.52 ms |

The preview test uses 800-point pages and a one-page viewport. Ordered page
ends support binary search after one linear pass per layout. Unordered ends
retain the linear fallback.

The agent measurements are medians of nine alternating runs under Node 26.
Each section contains `= Test N\nSome test text.\n\n` with N starting at zero.
Retrieval uses a 60,000-character budget, 2,000-character chunks and the request
`test`. Each search file repeats the document five times. The queries are
`xyz` and `test`. Compare the full outputs before timing.

MCP measurements are medians of 35 alternating runs with 156 words per
passage. Term postings retain row-specific accumulation order to preserve
scores. File listing and reads share metadata for one project revision.
Text and byte sizing still use live data.

### Edit to visible proof

With `BENCH=1`, run `compile-performance.spec.ts` in Chromium against each
production build on the same runner. One paired run gave these times in
milliseconds, including the normal edit debounce.

| Pages | Baseline p50 | Optimized p50 | Baseline p95 | Optimized p95 |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 307 | 307 | 310 | 310 |
| 10 with image | 309 | 309 | 323 | 322 |
| 200 | 370 | 359 | 1,771 | 1,785 |

Each row has ten edits, so p95 is the slowest sample. Both 200-page runs
mounted three pages and had a much slower first edit. These results do not
establish an improvement in compile latency.

## Local compile latency after adaptive scheduling

The next comparison uses `f691df1` as its baseline. It includes the earlier
startup and scrolling changes on both sides. Build both revisions with the
same dependency lock and staged fonts. Run the existing
`e2e/compile-performance.spec.ts` with `BENCH=1` in Chromium, mounting each
production build as the test image's web dist. Run the candidate, baseline,
baseline and candidate in that order on the same runner. Pool the ten edits
from each run per build and fixture. The table uses nearest ranks 10 and 19
out of 20 for p50 and p95, in milliseconds.

| Pages | Baseline p50 | New p50 | Baseline p95 | New p95 |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 308 | 102 | 321 | 193 |
| 10 with image | 310 | 110 | 314 | 197 |
| 200 | 368 | 156 | 1,755 | 226 |

These timings start at text insertion and include scheduling, worker
rendering, sanitization and the frame where the edited text is visible.
The benchmark inserts the next marker as soon as the previous proof paints.
On small documents this alternates between the isolated and burst delays.
Two-page edits took 90–102 ms or 189–193 ms. On the 200-page fixture,
following the first edit to the end of the document took 226 and 231 ms,
down from 1,755 and 1,764 ms. The preview still mounted only three pages.
This change comes mostly from skipping long scroll animations.

Separately, a warm Node worker comparison used six warmups and 24 edits
per 200-page project. With the body in an unchanged included file, median
source-map time fell from 7.22 to 3.89 ms. In one file it fell from 24.75 to
23.55 ms. This work runs after visual proof delivery and can delay subsequent
work on the same worker. The Typst WASM layout algorithm is unchanged.

## Typst WASM compilation

These measurements compare local builds with `a5743f1`. The pinned typst.ts
0.7.0 binary, document content, fonts and editor scheduling are unchanged.
Time intervals below are in milliseconds. Use a fresh process for each
revision and alternate build order to limit warmup effects.

### Sustained vector compilation

After staging the web fonts, run the same benchmark file on each revision.

```sh
pnpm --filter @galley/web copy-wasm
BENCH=1 pnpm exec vitest run --reporter=verbose packages/compiler/src/wasm-compile.bench.test.ts
```

Each of three paired runs performed 300 different edits to a 200-page
project. The timed interval includes mapping changed source into the VFS,
Typst layout and vector generation. It excludes rendering, hashing, source
maps, scheduling and painting. Pooling 900 samples per build gave the following
results on Apple silicon under Node 26.

| Metric | Baseline | Updated |
| --- | ---: | ---: |
| Vector p50 | 6.69 | 5.88 |
| Vector p95 | 8.52 | 8.24 |
| Compiles per second | 145 | 160 |
| Median process RSS growth over 300 edits | 383 MiB | 335 MiB |

RSS includes the test process and the WASM runtime. Memory still grows with
the edit history. Releasing each snapshot reduced the observed growth but
does not put a hard bound on the engine's internal caches. Tail latency
varied between runs.

### Browser and isolated service

Eight Chromium contexts per build started a fresh production worker from
a local HTTP origin serving `application/wasm`. Each rendered 80 revisions
of a 200-page text and math fixture. Median time from worker creation to
ready fell from 101 to 92 ms. Median time to the first SVG fell from 243 to
226 ms. After 20 warmups, the median of per-context median render times
fell from 9.95 to 9.20 ms. These timings omit the editor and DOM.

For the server comparison, run the following command and compare
`isolated-worker` with `precompiled-worker` in the same build. Both start
a fresh worker for every request. The latter compiles the installed modules
at startup and shares only compiled code with each thread.

```sh
BENCH=1 BENCH_SAMPLES=12 pnpm exec vitest run --reporter=verbose apps/compile/src/compile-paths.bench.test.ts
```

| Median edited render including worker startup | From bytes | Precompiled |
| --- | ---: | ---: |
| 2 pages | 99.5 | 71.2 |
| 10 pages with an image | 99.3 | 76.8 |
| 200 pages | 124.8 | 104.2 |

The isolated service numbers include worker creation and SVG rendering.
They exclude the one-time service startup probe and HTTP transport.

### Transfer size, typing and room loading

These comparisons use `22ee461` as the baseline.

The web server sends the `.gz` copy that the build writes beside each script,
stylesheet, font and WASM module. `index.html` is never precompressed. The Git
client is a separate chunk, loaded by the first Git action. A test keeps it out
of the module the editor loads at startup.

| Measurement | Baseline | Optimized |
| --- | ---: | ---: |
| Startup script, before compression | 570,648 bytes | 292,277 bytes |
| Scripts and styles named by `index.html`, as sent | 853,746 bytes | 177,147 bytes |
| All scripts and styles as sent | 4.02 MB | 1.27 MB |
| All fonts as sent | 9.34 MB | 6.04 MB |
| Room of 5,000 updates loaded from the file store | 6,678 ms | 215 ms |
| Room of 1,000 updates loaded from the file store | 793 ms | 37 ms |

The baseline error gutter read the whole document once per visible line. One
warning in a 300 KB document cost 510 ms per repaint of 60 lines. The gutter now
reads the ranges the editor already tracks, so the cost no longer grows with the
document.
