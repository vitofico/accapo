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

The [PR workflow](../.github/workflows/ci.yml) runs both jobs for changes
outside the documented file-only exclusions. A failing cross-browser job fails
that workflow. Repository rules determine merge requirements. JUnit reports
identify the failing engine and failed traces are retained briefly.

The separate [current Chromium diagnostic](../.github/workflows/browser-current.yml)
runs on a schedule or manual dispatch. It is advisory and does not change the
pinned browser baseline. The phone journey uses emulated touch and a resized
viewport. Check the physical keyboard and native input on actual devices.
