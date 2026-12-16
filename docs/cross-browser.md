# Browser checks

The full Docker suite runs Chromium against the production web bundle.
Run `scripts/check-ci full` to reproduce it. This includes the PostgreSQL
tests and the application type checks. Run `scripts/check-ci cross` to build
the web bundle and exercise the additional Firefox and WebKit workflows.

## What runs

The [Playwright SMOKE list](../apps/web/playwright.config.ts) selects these
files in [the browser suite](../apps/web/e2e). It is authoritative if this
guide and the configured paths diverge.

| Spec | Behavior |
| --- | --- |
| preview.spec.ts | Browser compilation, SVG and diagnostics |
| offline.spec.ts | Bundled fonts, worker and glyph paths without external requests |
| save-state.spec.ts | IndexedDB save indicators |
| cross-browser-workflow.spec.ts | Picker upload and image recovery after reload |
| phone-touch.spec.ts | Touch review while the available height changes |
| proposal-review-workspace.spec.ts | Proposal review and pane changes |
| server-copy.spec.ts | Second-device recovery with actual asset bytes |
| export-png.spec.ts | Decoded page images and archive order |
| inverse-sync-export.spec.ts | Source navigation and archive downloads |

## Reproducing a PR shard

The [PR workflow](../.github/workflows/ci.yml) runs the Docker checks in
parallel for changes outside the documented file-only exclusions. Each
[shard](../.github/workflows/test-shards.yml) builds from the same merge
commit. Vitest shards use separate PostgreSQL databases. Browser shards
start their own web services without PostgreSQL. The job log
shows the shard number and total. To reproduce a single job, run for example

```sh
scripts/check-ci checks
scripts/check-ci vitest 1/2
scripts/check-ci chromium 1/5
scripts/check-ci managed 1/1
scripts/check-ci firefox 1/1
scripts/check-ci webkit 1/1
```

Files stay intact. Chromium runs three workers per shard, except for the
managed sharing and server-copy specs. Those run serially in a separate
Chromium job because they inspect the same room registry. Keep new specs
using the signed-in stack on port 4179 in the `managedSpecs` list.
Firefox and WebKit each use two workers for the smoke files.

PR shards record actions and screenshots on failure without taking DOM
snapshots of every rendered SVG. To collect full traces, use the unsharded
`scripts/check-ci full` or `scripts/check-ci cross`.

Every shard uploads its own JUnit report. Failed browser jobs also retain
traces. The two original check names aggregate the results. Release evidence
requires all Docker checks, Vitest and Chromium shards to pass, and reuse
requires a successful workflow including both smoke suites. Local full and
release fallback runs remain unsharded.

The separate [current Chromium diagnostic](../.github/workflows/browser-current.yml)
runs on a schedule or manual dispatch. It is advisory and does not change the
pinned browser baseline. The phone journey uses emulated touch and a resized
viewport. Check the physical keyboard and native input on actual devices.
