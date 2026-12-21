# ADR-0028 — Workspace palettes and modes

## 2026-12-21 amendment — Plum Press

Plum Press replaces the gold and parchment colours of Press to distinguish it
from Golden Ochre. It uses plum on lavender in light mode and lilac on deep
plum in dark mode. Saved `press` selections use the new colours automatically.
Studio is the default for missing or invalid preferences. The bare root still
represents an explicit Golden Ochre selection after startup.

## 2026-12-12 amendment — Aegean

Aegean uses the stored skin `aegean`. Actions, focus and selected controls
use blue. Terracotta distinguishes section labels and tags, while slate
carries supporting text. The dark editor uses deeper navy to preserve syntax
contrast. Agent, status and document paper colours keep their own roles.
Golden Ochre remains the default. Both backgrounds work in either mode.

## 2026-12-11 amendment — Press returns to Appearance

Appearance offers Golden Ochre, Studio and Press. Press keeps its existing
`press` identifier and the original light and dark colours. The document root
holds the applied settings as people navigate the workspace in the same tab.
If the browser refuses to save a change, the new choice still applies until
the tab reloads, when Accapo reads the saved preferences again.

Appearance offers Paper Layers and Plain across all palettes and modes. Saved
Ochre Corner selections resolve to Paper Layers.

## 2026-12-10 amendment — Golden Ochre

Golden Ochre is now Accapo's default palette. Settings offers Golden Ochre and
Studio. A saved Press choice retains its original palette until the user picks a
different one. The existing `galley.skin` and `galley.theme` storage keys
continue to resolve saved choices. Without a saved mode, Accapo follows the OS.

The bare `:root` supplies Golden Ochre light, and `:root[data-theme="dark"]`
supplies its dark variant alongside shared dark syntax, agent and status colours.
Studio and saved Press choices use explicit `data-skin` values. Golden Ochre
pairs chalk (`#f6f1e7`) and charcoal (`#292621`) with accessible action fills
(`#805817` light, `#e6b75e` dark) and a fine ochre rule (`#d5a13e`). The
existing wordmark, artwork choices and Typst proof paper are independent of
the palette.

Appearance offers Paper Layers, Ochre Corner and Plain on every palette.
The legacy `artwork` value and missing or unknown background preferences
resolve to Paper Layers. An explicit `ochre-corner` or `plain` choice
persists. Artwork can appear in the workspace chrome and preview margins.
The rendered and exported document retains its Typst colours.

## Original decision (June 2026)

- **Status:** Accepted (2026-06-19); amended (2026-06-21) to make **Studio** the
  default skin — the bare `:root` is now Studio-light, the palette of the Galley
  logo (`#f0510e`), so the un-skinned app (including the boot-time sign-in screen)
  already wears the brand. Press becomes the opt-in alternate.
- **Context:** the visual-rebrand work established a tangerine identity (Studio)
  but Galley's hosted product (galley-cloud) has a distinct gold/parchment identity
  (Press). ADR-0028 records the model that ships both as first-class palettes.

## Context

Galley has always had a light/dark mode switch (`data-theme`). The rebrand introduced
a second identity — warm gold-and-parchment (Press) — alongside the original tangerine
(Studio). Rather than picking one, the decision is to ship both as *skins*, keeping the
mechanism consistent with the existing mode axis. The design mockup `style-preview.html`
was the visual origin.

The Galley logo (`mark.svg` / `favicon.svg`) is a tangerine (`#f0510e`) tile — the
Studio accent. Shipping Press as the `:root` default meant the un-skinned surfaces
the router never owns (notably the boot-time sign-in card in `AuthGate`, which
`main.tsx` renders before any route shell applies a skin) painted gold, clashing
with the tangerine logo beside them. The 2026-06-21 amendment flips the default so
the bare stylesheet matches the logo with no JS and no FOUC.

## Decision

### Two orthogonal axes on `<html>`

| Attribute    | Values                          | Meaning          | Default              |
|--------------|---------------------------------|------------------|----------------------|
| `data-skin`  | absent (= `studio`) \| `"press"`| palette identity | absent → **studio**  |
| `data-theme` | absent (= light) \| `"dark"`    | light/dark mode  | absent → **light**   |

**Absence = default for both.** The bare `:root` block IS the Studio-light palette.
No `data-skin` means Studio; no `data-theme` means light. This mirrors the existing
mode contract exactly and guarantees the pre-hydration paint already shows the correct
default — no FOUC on the happy path, and the un-skinned sign-in screen wears the logo's
tangerine without any JS having run.

The four resulting selector blocks:

| Combination   | Selector                                      | File         |
|---------------|-----------------------------------------------|--------------|
| Studio · light| `:root`                                       | `styles.css` |
| Studio · dark | `:root[data-theme="dark"]`                    | `theme.css`  |
| Press · light | `:root[data-skin="press"]`                    | `theme.css`  |
| Press · dark  | `:root[data-skin="press"][data-theme="dark"]` | `theme.css`  |

The shared dark lifts (`--syn-*`, `--agent*`, `--ok/--warn/--err`) live in the
default-dark `:root[data-theme="dark"]` block and are inherited by BOTH dark skins
(a skin swap must never alter code readability or agent/status semantics).

### Studio is the default — the face of Galley

Studio (tangerine on white) is the `:root` default — it is the Galley logo's palette,
so the un-skinned app already reads as Galley. Press (warm parchment, gold CTA, deep
bronze emphasis) is the opt-in alternate skin, selectable in Settings and persisted via
`galley.skin` in `localStorage`. The `index.html` `<meta name="theme-color">` and the
pre-paint background are set to the Studio grounds (`#ffffff` light / `#101113` dark).

### Skin-varying tokens (22)

The following 22 tokens resolve to different values per skin; all other tokens are shared:

```
color-scheme
--paper  --paper-raised  --paper-sunk  --paper-hi  --preview-gutter
--ink    --ink-soft  --ink-faint
--line   --line-strong
--brand
--accent  --accent-deep  --accent-soft  --on-accent
--shadow-1  --shadow-2  --shadow-doc
--chrome  --chrome-opaque  --chrome-border
```

### What stays shared (cross-skin constants)

- **`--doc-paper: #fdfcf9`** — the rendered document sheet is invariant across all
  four palettes. A skin swap must never alter the document's visual page.
- **`--agent*` (teal family)** — the agent accent is semantic ("peer, not brand").
  It stays in the same teal family (`#0c6a63` light / `#46b8b0` dark) in both skins
  so the meaning survives a skin swap.
- **`--syn-*`** — syntax-highlight colors stay constant; swapping a skin must not
  alter code readability.
- **Status colors (`--ok`, `--warn`, `--err`)** — token names and semantic mapping
  (green=ok, amber=warn, red=err) are invariant across skins; only per-mode
  (light/dark) lightness differs. They are NOT skin-varying.
- Radii, font stacks, spacing, and all structural tokens are shared.

### Guards

1. **Four-palette AA contrast matrix** (`theme.test.ts`) — every foreground/background
   pair across all four token sets must pass the normal-text WCAG AA floor (4.5:1).
   Explicit pins cover: `--accent-deep` on `--paper`/`--paper-raised`, `--ink-soft`
   on `--paper`, `--on-accent` on `--accent`, and status colors on their surfaces.
   `--doc-paper` must be identical across all four (asserted). Studio keeps its vivid
   `--brand: #f0510e` signature while action fills use `--accent: #ab411c` so even
   small white button labels clear AA. Shared `--accent-hover` mixes the active
   action fill with 8% black; the text-oriented `--accent-deep` must not fill
   buttons because Press-light uses dark labels. Both action states clear AA. Syntax colors, including comments, are checked
   on every skin's raised editor surface and its actual active-line overlay. Tertiary
   hint text also clears AA on translucent chrome over the rendered page.
2. **Brand-literal discipline** (`skin-discipline.test.ts`) — a static guard asserts
   that no brand-fill hex literal from EITHER skin remains in component CSS, so a
   hardcoded color cannot survive a skin swap in either direction: Studio
   (`#f0510e`, `#ab411c`, `#ad4b00`, `#ff6a3d`, `#ff9170`, `#fdeae0`) and Press (`#e8b04b`,
   `#c9912f`, `#8a5a12`, `#f6ead0`). A future leak fails CI.

## Consequences

- `styles.css` `:root` is the Studio-light palette; Press's values live in
  `[data-skin="press"]` blocks in `theme.css` — the four palettes keep identical
  values regardless of which is the `:root` default, only the selector context moves.
- Skin choice is persisted and applied before first paint (mirrors existing mode
  bootstrap), so there is no FOUC on returning visits either.
- The constraint of ≤ 2 skins is deliberate: each additional skin multiplies the
  contrast-matrix surface (4 pairs per token per skin). Three skins = 12 pairs.

## Non-goals

- User-authored or custom themes.
- More than two skins at launch.
- Per-document or per-project skins.
- A theme marketplace or skin import/export.

## Alternatives considered

- **One skin only (pick Press, drop Studio)** — rejected. Studio is the current
  production identity; dropping it immediately is a regression for users familiar
  with the tangerine palette, and the mechanism to support two skins costs very
  little once the two-axis model is in place.
- **CSS class instead of `data-skin` attribute** — rejected. `data-skin` is
  consistent with `data-theme` and is a semantically meaningful attribute, not a
  presentational class.
- **JS-only theming (no CSS custom properties)** — rejected. The existing
  `var(--…)` cascade is already in place; inline JS switching would be slower and
  require touching every component.
