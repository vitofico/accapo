# ADR-0028 — Workspace palettes and modes

- **Status:** Accepted (2026-06-19). The initial Studio and Press palettes
  established two independent appearance settings. Golden Ochre is now the
  default palette.

## Decision

Palette, mode and background are device-wide preferences.

| Preference | Storage key | Root attribute | Resolution |
|---|---|---|---|
| Colour palette | `galley.skin` | `data-skin` | A saved Golden Ochre, Studio or Press choice, otherwise Golden Ochre |
| Mode | `galley.theme` | `data-theme` | A saved light or dark choice, otherwise the OS preference |
| Background | `galley.backgroundStyle` | `data-background-style` | Plain or Artwork, with Artwork as the default |

Appearance offers Golden Ochre and Studio. A device with a saved Press choice
continues using the Press palette until the user picks another one. The storage
keys keep their original names across the Accapo rename.

The bare `:root` in `styles.css` is Golden Ochre light. In `theme.css`,
`:root[data-theme="dark"]` supplies the Golden Ochre dark tokens and the
syntax, agent and status colours shared by all dark palettes. Studio and
Press override the workspace colours with `[data-skin]` selectors. Their
dark overrides use both attributes. The HTML and install manifest use the
Golden Ochre startup colours. The app reads and applies the saved preferences
before rendering the loading and sign-in surfaces.

Golden Ochre uses chalk (`#f6f1e7`) and charcoal (`#292621`) grounds. Actions
use `#805817` in light mode and `#e6b75e` in dark mode. The `--brand` colour
(`#d5a13e`) supplies the fine proof rule. The wordmark and mark are assets
independent of the palette.

## Shared rendering

- Rendered proofs use `--doc-paper: #fdfcf9` in all palettes. Typst controls the
  colours inside the rendered SVG.
- Syntax, agent and status colours follow the mode and retain their semantic
  roles across palette changes.
- Typography, spacing and radii are shared. Artwork is an independent choice
  for library, authentication, settings and loading surfaces.

## Verification

- `theme.test.ts` checks all six palette and mode combinations for normal-text
  AA contrast in chrome, including translucent chrome over paper. It also
  checks CTA fills and hover states, editor syntax and the invariant proof
  paper token.
- `skin-discipline.test.ts` checks that component styles use palette tokens.
- Browser tests cover appearance choices, reloads, library and editor
  navigation, and the rendered proof colours.

Appearance settings are device-wide. Per-document styling belongs to Typst.
