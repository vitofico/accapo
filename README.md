<p align="center">
  <img src="docs/assets/galley-logo.svg" alt="Accapo" width="322" />
</p>

<p align="center">Accapo was previously called Galley.</p>

<p align="center">
  <em>An open-source, <strong>local-first</strong>, <strong>model-agnostic</strong>,
  <strong>AI-native</strong> document workspace built on
  <a href="https://typst.app">Typst</a>.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue" alt="License: AGPL-3.0-only" /></a>
  <a href="https://typst.app"><img src="https://img.shields.io/badge/built%20on-Typst-239dad" alt="Built on Typst" /></a>
  <a href="docs/security-model.md"><img src="https://img.shields.io/badge/security-threat%20model-success" alt="Security: threat model" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen" alt="PRs welcome" /></a>
  <a href="https://ko-fi.com/vito507767"><img src="https://img.shields.io/badge/Ko--fi-support%20this%20project-ff5e5b?logo=ko-fi&logoColor=white" alt="Support this project on Ko-fi" /></a>
</p>

<p align="center">
  <strong><a href="https://vitofico.github.io/accapo/">▶ Try the live demo</a></strong> —
  no signup, no API key. Everything runs in your browser. It's meant for the
  built-in offline Demo agent — don't enter a real API key or GitHub token there.
</p>

<p align="center">
  <a href="https://vitofico.github.io/accapo/">
    <img src="docs/assets/galley-editor.png" width="900"
      alt="The current Accapo workspace: multi-file Typst source and the compiled Annus Mirabilis manuscript in Studio light." />
  </a>
</p>

The workspace above is the bundled **Annus Mirabilis** demo: multiple Typst
files, a real nine-page compile, source editing and the offline Demo agent.
Open **Contents** for **Files** and **Outline**. Pin it to keep it open while
working. Choose **Write**, **Split**, or **Page**. The header shows which project is open and whether it is saved on
this device. Use **Export** for the finished document or **⌘K / Ctrl+K** to find
an action. On a phone, **Write**, **Page** and **Agent** are in the bottom bar,
with files and headings under **Contents**.

To try the journal formats, open **Projects → Templates → Journal layout
examples → Use template**. Use **Journal style** above the preview to switch the same heat
pump study between IEEE Access, Sensors, Applied Energy, and Scientific Reports
layouts. The project saves the selection in `/journal-format.typ`, and PDF export
uses the selected layout.

<details>
<summary>See an agent proposal and a different desk theme</summary>

<p align="center">
  <a href="docs/assets/readme-agent-review.png"><img src="docs/assets/readme-agent-review.png" width="100%" alt="Accapo's offline Demo agent has compiled a proposed section and presents its diff with Accept and Reject controls, on the dark Press desk."></a>
</p>

Open **Agent** to try the offline Demo model with a sample section. In **Ask**
mode, open **Review changes** when the proposal is ready. Compare the **Current**
and **Proposed** at the changed passage. If Accapo cannot locate it on the page,
the review opens at its source diff. Finish with **Accept
changes**, **Reject**, or **Refine**.

<p align="center">
  <a href="docs/assets/readme-editor-press-dark.png"><img src="docs/assets/readme-editor-press-dark.png" width="100%" alt="The same Annus Mirabilis manuscript on Accapo's dark Press desk; the typeset page retains its paper colours."></a>
</p>

In **Settings → Appearance**, choose **Studio** (default), **Golden Ochre**, **Plum Press**, or **Aegean**.
Pair any palette with **Paper Layers** or **Plain**, and choose
**Light** or **Dark**. Accapo follows your device’s color scheme until you choose
a mode. The proof and exported document retain their Typst styling, which you
can edit directly or with **Change style**.

</details>

The name comes from the Italian _a capo_, the act of starting a new line.
The workspace takes you from the first line through the proofing loop:
**compile → inspect → correct → repeat.**

Accapo is, conceptually, "AI-enhanced ShareLaTeX, but Typst instead of LaTeX, open source,
and not locked to one vendor's cloud or model." The differentiation is three
bets a cloud-only, single-vendor product structurally cannot make:

1. **Agentic, not autocomplete.** Typst compiles in milliseconds and emits
   structured, machine-readable diagnostics. That makes a tight
   **edit → compile → read errors → self-correct** loop cheap. _That loop is the
   product._
2. **Local-first.** The Typst compiler runs in the browser via WASM
   ([`typst.ts`](https://github.com/Myriad-Dreamin/typst.ts)). Your document and
   your compile stay on your machine. Server-side compile is an optional
   enhancement, never a dependency. _(See the honest [local-first
   definition](docs/vision.md#what-local-first-means-and-doesnt) — remote model
   endpoints still receive your document.)_
3. **Bring-your-own-model.** A provider abstraction runs the agent against any
   OpenAI-compatible endpoint, Anthropic, or a local Ollama. Model choice is
   config, never a fork.

## Status

Accapo works end-to-end in the browser today: a CodeMirror editor with a live
SVG preview (typst.ts compiling in a Web Worker) and the human-in-the-loop
agent loop — **request → self-correct → diff → Accept/Reject → re-render**.
Bring your own model (any OpenAI-compatible endpoint, Anthropic, or a local
Ollama) or use the built-in offline **Demo** agent. Real-time collaboration is
opt-in — open **Share** and confirm publication to enable Yjs CRDT co-editing with the
**agent as a peer**, presence, and per-author attribution ([ADRs
0005–0012](docs/decisions)). Multi-file projects and templates, named versions
with visual compare, broad import/export (Markdown, LaTeX, Overleaf `.zip`,
Zotero/`.bib` and native source `.tar` in; PDF/PNG, [LaTeX journal manuscripts](docs/latex-export.md), source bundles and Git projections out), and opt-in MCP access behind an explicit
consent gate round it out. Self-host with Docker compose or Kubernetes; the
whole test suite (typecheck + unit + Playwright e2e) runs **in Docker**. See
the [CHANGELOG](CHANGELOG.md) for the full feature inventory and the
[roadmap](docs/roadmap.md) for what's next.

### Review the document before sharing

Use **Search actions** (⌘K / Ctrl+K) to open **Document tools** for deterministic, offline
review tools. On a phone, find **Document tools** in **Menu**.

| Open                                              | What you can review                                                                                                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Before you send**                               | Current preview SVG page count and optional portrait A4/Letter checks, plus source editorial markers. Results distinguish passed, failed and unavailable; stale previews do not pass. PDF export is compiled separately. |
| **Meaning changes to check** in a proposal diff   | Changed numbers, dates, units, citation keys and selected obligation/negation words alongside the normal diff. These are attention flags, not semantic or factual verification.                                          |
| **Document workbench → Living numbers**           | Import project CSV/JSON, name a scalar and link its exact document passage. Changed source versions flag potentially stale prose; preview and Accept a compiled refresh.                                                 |
| **Document workbench → Evidence lens**            | Manually link a claim passage to a retained source version and excerpt, mark your review, and see changed or unavailable links. This records a review decision, not an automatic fact-check.                             |
| **Layout auditions** on the project main document | Compile three local scratch margin variants, compare previews and page caps, then review and Accept one. Original wording/assets/text-size rules stay intact; minimum rendered font size is not verified.                |
| **Document workbench → Reviewer response desk**   | Paste comments, link passages, track resolutions, review proposed revisions and draft replies; use **Download response letter** for Markdown export.                                                                     |

Workbench revisions and layout auditions require a successful local scratch
compile and explicit **Accept**. Accept rechecks current source/project input,
including main entry and resolved asset bytes, before any live write. Missing or
changed dependencies require a new preview. These tools do not certify PDF
compliance, claim truth or minimum font size.

Workbench records live in the canonical project CRDT and retain their source
versions. Native source bundles and Git projections carry only the validated
known `.galley/workbench.json` record alongside existing export contracts;
device/secret metadata stays excluded. Native import preserves source paths,
contents and binary bytes through the review-and-Accept flow. See
[document checks and layout auditions](docs/document-checks.md) and the
[workbench workflows and limits](docs/document-workbench.md).

### Default product & routes

Accapo uses **path-based routes** (a tiny History-API router):

- **`/`** — the **Projects page**, the landing surface (create / open / import projects).
- **`/p/<id>`** — a specific **local-first project** (auto-saved to the browser, reload-survivable). On a self-hosted instance with sign-in, the server also keeps a copy of its text by default, so clearing the browser's data does not lose it; hosted asset storage also copies images and project fonts. Each project can opt out across the account ([ADR-0035](docs/decisions/ADR-0035-server-copy-by-default.md)).
- **`/library`** — the project dashboard.
- **`/join/<room>`** — share-link entry (joins a collaboration room; carries `?sync=` / `?role=`).
- **`/c/<id>`** — one of your connected projects, opened from its server copy on a device that does not hold it (hosted connector without server copies; with them, the project is restored to `/p/<id>`).
- **`/settings`** — device-scoped settings.
- **`/settings/whats-new`** — recent features, linked from Settings.

Collaboration is an explicit **Share** action, never on by default. The only
editor-on-home hatch is **`?seed=…`** (the seeded Einstein showcase, also the e2e entry).

## The core loop

```
User request
   │
   ▼
Agent proposes edits (search/replace blocks)
   │
   ▼
Apply to a SCRATCH copy ──► compile ──► read diagnostics
   │                                         │
   │   ◄── errors? revise (up to MAX_ITERS) ─┘
   ▼
Clean compile → present a reviewable diff
   │
   ▼
User clicks Accept ──► apply to live document
        or Reject  ──► discard scratch
```

**Ask** is the default: proposals wait for human **Accept** or **Reject**.
Explicit per-project **Auto** settings for the in-app agent and separately
authorized MCP grants use the established guarded acceptance paths, with
checkpoints and Undo; MCP proposals additionally require authenticated provenance.
See the [acceptance decision](docs/decisions/ADR-0025-agent-acceptance-unification.md)
and [security model](docs/security-model.md). Workbench revisions and layout
auditions retain their explicit human review gate.

## Bring your own agent (no API key)

Open **Settings → Agent Access** (`/settings#agent-access`) to copy commands
for your Accapo instance. Your MCP client supplies the model and handles billing.
Choose one connection to start.

- **Hosted connector** works with the browser closed if your server offers it.
  Connect a project, let it sync and create a token for your client. Copy the
  MCP address and use the token as a bearer credential. For Codex, set
  `ACCAPO_MCP_TOKEN` in its environment and copy the hosted command from Settings.
  [Hosted setup and token scope](docs/mcp.md#work-with-the-browser-closed).
- **Local bridge** works with an open Accapo tab. From this checkout, install
  the bridge once with Node 20+ and pnpm.

```bash
pnpm install --frozen-lockfile && (cd apps/mcp && pnpm link --global) && galley-mcp --help
```

For local access, click **Enable until revoked**. Run the private pairing
command once in a terminal. When it prints `paired and stored durably`, press
Ctrl+C and run the **Codex** or **Claude Code** registration command from
Settings. [Local setup and single-project access](docs/mcp.md#pair-a-local-client).

Restart your client and paste this into chat.

> Use Accapo to call get_capabilities and list_projects. Tell me the connection mode and project names. Make no changes.

Your agent can search literal text or related passages, inspect citations and writing goals,
and use `preview_changes` to correct a draft before publishing a proposal.
It can also check pending proposals by ID. The separate `compile` tool checks
the live project. Room mode needs a loopback compile service. Paired mode
can use the browser preview. Ask requires human acceptance. Auto requires
separate explicit authorization and records a checkpoint before applying.

Use `import_files` to add text or convert Markdown and LaTeX into one proposal
that always waits for human review. Hosted clients can inspect retained server
checkpoints and receive a PDF as an embedded resource.

Control mode goes further and lets the agent list your library and ask to open a
project, behind a one-time pairing code, per-project read grants that default to
zero, and approval when opening a project under a new access scope.

Existing MCP clients should follow the [v2 migration guide](docs/mcp-v2-migration.md) before upgrading.

→ **[Use your own coding agent with Accapo](docs/mcp.md)** for the walkthrough,
or [the full kernel reference](docs/mcp-kernel-setup.md) for every flag.

## Monorepo layout

```
galley/
├─ apps/
│  ├─ web/          # React + Vite app: editor, preview, agent panel, diff UI
│  ├─ web-server/   # tiny Hono static server for the built SPA (self-host runtime)
│  ├─ sync/         # @galley/sync — optional y-websocket collaboration server
│  ├─ compile/      # optional server-side Typst compile service (Hono + @galley/compiler)
│  ├─ proxy/        # thin, optional, self-hostable model-API proxy (keys off the browser)
│  └─ mcp/          # inbound MCP local kernel: exposes the agent tools to external MCP clients
├─ packages/
│  ├─ compiler/     # typst.ts wrapper: check(), render(), export() — in a Worker
│  ├─ agent/        # agent loop, tools, provider abstraction
│  ├─ collab/       # Yjs CRDT doc, presence, and cross-peer author attribution
│  ├─ auth/         # generic OIDC (Auth Code + PKCE) auth core
│  ├─ persistence/  # ProjectStore / CrdtStore / VersionStore adapters
│  └─ shared/       # cross-package types: Diagnostic, EditBlock, AgentEvent, …
├─ docs/            # foundation docs (start here ↓)
├─ AGENTS.md        # rules for AI agents working ON this repo
└─ CONTRIBUTING.md
```

`compiler` and `agent` are framework-agnostic (no React) so they can be reused
server-side. The optional server pieces — `apps/proxy` (model proxy, keys off the
browser), `apps/sync` (collaboration relay), and `apps/compile` (server-side
compile) — are self-hostable and used only when configured. The sync relay can
optionally persist project state; the proxy is stateless. The default browser
single-user path needs none of them (see the [ADRs](docs/decisions)).

## Documentation

Read these in order:

| Doc                                                                    | Purpose                                                                                 |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [`docs/vision.md`](docs/vision.md)                                     | Product principles, the three bets, non-goals, honest definitions                       |
| [`docs/architecture.md`](docs/architecture.md)                         | Package boundaries, data flow, the worker model, source-of-truth rules                  |
| [`docs/roadmap.md`](docs/roadmap.md)                                   | What's built, what activates with config, future directions                             |
| [`docs/security-model.md`](docs/security-model.md)                     | Threat model, per-surface posture, deployment hardening checklist                       |
| [`docs/self-host.md`](docs/self-host.md)                               | Docker compose + Kubernetes packaging                                                   |
| [`docs/server-and-collaboration.md`](docs/server-and-collaboration.md) | Server topology, accounts/auth, Yjs collaboration, agent-as-peer (design rationale)     |
| [`docs/agent-loop.md`](docs/agent-loop.md)                             | The agent state machine, tools, iteration/error/cancel handling, event stream           |
| [`docs/editing-and-diff.md`](docs/editing-and-diff.md)                 | Search/replace contract, scratch isolation, diff, Accept/Reject conflicts               |
| [`docs/document-checks.md`](docs/document-checks.md)                   | Current-output/source checks, meaning flags and compiled layout auditions               |
| [`docs/document-workbench.md`](docs/document-workbench.md)             | Living numbers, evidence links, reviewer responses and portable records                 |
| [`docs/compiler.md`](docs/compiler.md)                                 | typst.ts init, worker protocol, fonts, diagnostics normalization, preview/export        |
| [`docs/providers.md`](docs/providers.md)                               | Provider types, capability probing, CORS/key caveats, local vs remote privacy           |
| [`docs/mcp.md`](docs/mcp.md)                                           | Drive Accapo from Claude Code or Codex over MCP, on your own plan instead of an API key |
| [`docs/decisions/`](docs/decisions)                                    | Architecture Decision Records (ADRs)                                                    |

## Quick start

The fastest path — run it with Docker (no toolchain needed):

```bash
docker compose up --build    # → http://localhost:8080
```

The **Demo (offline)** model lets you try the full agent loop with no provider
or API key configured; open **Settings** to point at an OpenAI-compatible
endpoint, Anthropic, or a local Ollama.

For development, use **Node ≥ 20** and **pnpm 9.15.9**, as declared in
[`package.json`](package.json):

```bash
pnpm install --frozen-lockfile
pnpm dev          # runs @galley/web
```

The canonical checks run **in Docker** from the current source:

```bash
scripts/check-ci        # lint, security/dependency audit, typechecks, PostgreSQL/unit tests, web build, Chromium
scripts/check-ci unit   # iteration: lint, typechecks and unit tests
scripts/check-ci cross  # Firefox/WebKit smoke for UI/compiler changes
```

The wrapper builds fresh images and collects artifacts in `.ci-results` by
default. See [security scanning](docs/security-scanning.md) for additional scanners.

## Self-hosting

`docker compose up --build` starts **web + proxy + sync**, with their published
ports bound to loopback. Open [localhost:8080](http://localhost:8080). The browser
uses proxy/collaboration only when configured; server compile stays off.
For a web-only process, run `docker compose up --build web`. The web app compiles
Typst in the browser by default, so it is complete on its own. See the
[self-host guide](docs/self-host.md) and [Kubernetes README](deploy/k8s/README.md).
For [optional managed AI with Svincolo](docs/svincolo.md), use the Compose override or
the `auth-svincolo` Kubernetes overlay. Signed-in writers can discover models,
preview generated images and search selected projects by meaning when the
corresponding routes are available. The default installation stays local-first.


**Enabling server-side compile (opt-in).** The heavier compile service isn't run
by default, so `Settings → Compile → Server` reports "Not configured." To wire it
up, use the ready-to-run overlay:

```bash
docker compose -f docker-compose.yml -f docker-compose.compile.yml \
  --profile compile up --build
```

It pre-sets `GALLEY_COMPILE_URL=http://127.0.0.1:3001/compile` (the
browser-reachable endpoint) so Server/Auto "just work"; the default
`docker compose up` leaves compile disabled. Details in
[`docs/self-host.md`](docs/self-host.md#enabling-server-side-compile).

## License

The [Galley CLA version 1.0](CLA.md) and [historical branding policy](TRADEMARKS.md)
use the previous project name. Accapo retains the existing workspace, CLI and
image identifiers for compatibility. Settings → **Source and licenses** lists
the distribution notices and build revision when supplied by the builder.

Accapo is licensed under **AGPL-3.0-only** (see [`LICENSE`](LICENSE)): use,
modify, and self-host freely; if you offer a **modified** Accapo to others over
a network, you must publish your modified source under the same license. The
"Accapo" name and logo are protected separately by the
[trademark policy](TRADEMARKS.md) — forks must rename. Contributions require
the [CLA](CLA.md) (see [CONTRIBUTING](CONTRIBUTING.md)).

The Typst compiler Accapo builds on is **Apache-2.0** (permissive — building on
it is fine); keep the name distinct (don't name anything "Typst") and ship
Typst's `NOTICE` if you ever redistribute its binary. See
[`docs/vision.md#licensing--branding`](docs/vision.md#licensing--branding).
