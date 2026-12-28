# Proofs, recovery and service limits

The web build generates gzip variants of its scripts, styles, fonts, SVG and JSON
files and the two WASM modules. The web origin negotiates them by `Accept-Encoding`, varies the cache key accordingly and uses
representation-specific ETags. Keep proxy compression disabled for responses
already carrying `Content-Encoding`. Identity responses remain available.

The browser uses `GET /compile` to discover the configured `limits` before
posting to an explicitly selected compile origin. File and encoded request
sizes are checked locally against known limits. Older services can still
enforce limits at POST. No asset is removed to meet a limit.

The compile service shares its concurrency cap between jobs and readiness
checks. With 10-second polling, the idle detection target is 45 seconds
including a 30-second cached verdict and a 5-second abort deadline. Under
saturation the last known verdict includes `busy: true`. Metrics include
`syntheticStarts`, `syntheticBusy` and `syntheticProcessCpuMicros`. CPU time
includes overlapping process activity. Use an otherwise idle service to
estimate probe cost. The liveness endpoint never runs a compiler.

The sync relay maintains per-owner storage totals. It reloads ownership
metadata because another process can transfer a project. It walks the
requesting owner's Git trees on refresh, coalescing concurrent requests and
blocking growth on accounting failures. Restart performs a full reconciliation.
The hosted run list polls at 3 seconds during active work and 60 seconds
when idle. Hidden tabs pause and failures retry with growing delays.

Native recovery export checks tar header and padding sizes before
reading live asset bytes. The archive is limited to 128 MiB, each entry to
32 MiB. A smaller history selection is available. To verify a saved archive,
choose the downloaded tar. A disposable local worker checks the manifest,
rebuilds the proof and compares source, binary hashes including project fonts,
page sizes and selectable text. It loads only bundled compiler resources.
Unavailable packages and image-only proofs require manual review. A passing
check can record the verified revision. This does not certify the printed
appearance of individual glyphs or images.

PNG page ranges support cancellation and direct-to-disk streaming in browsers
with a file picker. In-memory downloads stop at 64 MiB. Proposal review also
compares up to 300 labeled captions and headings in each frozen proof. The
layout list links both page positions and reports fresh overflow diagnostics
and ambiguous anchors. Dynamic or duplicated text may remain unresolved.
