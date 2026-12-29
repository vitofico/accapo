# The Agent Loop

> The core of Galley. The state machine, the tools, the iteration/error/cancel
> rules, and the event stream. Get this right and the thesis holds.

## Thesis

Typst's fast, structured compile lets the agent **verify its own work** before a
human sees it. The loop runs edits against a scratch copy, reads the compiler's
diagnostics, and self-corrects until the document compiles cleanly — then stops
and asks the human to Accept or Reject.

## Tools exposed to the model

| Tool | Signature | Effect |
| --- | --- | --- |
| `read_document` | `() → string` | Returns the current scratch source **with line numbers** (for the model's reference; edits use search/replace, not line numbers). |
| `propose_edit` | `(edits: EditBlock[]) → CheckResult` | Applies search/replace blocks to the **scratch copy**, then auto-runs `check()` and returns its diagnostics. The model's main lever. |
| `compile` | `() → CheckResult` | Compiles the current scratch copy for diagnostics + page count, without editing. |

`EditBlock` = `{ search, replace }` (unique exact match). See
[`editing-and-diff.md`](editing-and-diff.md) for the full apply contract,
including failure handling — apply failures are returned to the model as
structured `EditFailure`s, not exceptions.

### Project-scoped read-only tools (seam-gated, default OFF)

When a run is given an optional **project seam** (the multi-file editor and the
MCP control surface pass one; a bare single-document run does not), the loop
additionally offers read-only tools over the *whole project*, appended after the
core trio:

| Tool | Signature | Effect |
| --- | --- | --- |
| `list_files` | `() → string` | List the project's file paths. |
| `read_file` | `(path, startLine?, endLine?) → string` | Read one project file by path (line-numbered, size-capped). A cut result names the line to continue from. |
| `search_project` | `(query) → string` | Literal, case-insensitive substring search across every file. |
| `list_bibliography` | `() → string` | Compact, de-duplicated, globally-uniquely-keyed list of every `.bib` entry (`key — authors (year). title. doi/url`). **Prefer it over `read_file` for a bibliography** — a large `.bib` usually exceeds `read_file`'s cap and is silently truncated, whereas this returns one bounded line per entry. Only BibTeX `.bib` is covered, **not** Hayagriva `.yml`. |

These are **default OFF**: without the seam they are neither advertised nor
runnable, and the request payload is byte-for-byte the legacy core-trio set. Both
the parsing *work* and the *output* are bounded by explicit caps (a tool result
can never blow the model context), and every echoed field — a peer-authored path,
a `.bib` cite key or title — is escaped, so it cannot fake tool-output lines.

> **Note:** the loop's per-iteration feedback is **textual** — diagnostics and
> page count; the loop never consumes the rendered output. *Visual* layout
> judgment (sending a render thumbnail to a vision-capable model) exists as a
> separate, capability-gated feature outside the loop. Compile-clean is the
> loop's contract.

## State machine

```
        ┌──────────┐
        │  START   │  snapshot base {source, revision, hash}; iter = 0
        └────┬─────┘
             ▼
        ┌──────────┐   model may call read_document / compile freely here
        │  THINK   │◄────────────────────────────┐
        └────┬─────┘                              │
             │ model calls propose_edit           │
             ▼                                    │
        ┌──────────┐                              │
        │  APPLY   │  applyEdits(scratch, blocks) │
        └────┬─────┘                              │
        ok? ─┤── fail ──► return EditFailure[] to model ─┐
             │ ok                                        │
             ▼                                           │
        ┌──────────┐                                     │
        │ COMPILE  │  compiler.check(scratch)            │
        └────┬─────┘                                     │
             ▼                                           │
        errors? ──yes── iter<max? ──yes── iter++ ───────►┘ (feed diagnostics back)
             │                  └─ no ─► STOP (max_iters_reached)
             │ no errors
             ▼
        ┌──────────┐
        │   DONE   │  outcome = compiled_clean; emit accumulated diff
        └──────────┘
```

### Stop conditions (outcomes)

| Outcome | When |
| --- | --- |
| `compiled_clean` | scratch `check()` returns no errors |
| `max_iters_reached` | hit `maxIters` (default **5**) still with errors — stop anyway, present what we have, warn the user |
| `no_edits` | model answered without proposing any edit (e.g. a question) — present text, no diff |
| `cancelled` | user cancelled, or new run started, or `AbortSignal` fired |
| `error` | model/transport/compiler error the loop couldn't recover from |

Warnings (not errors) do **not** block `compiled_clean`; they are surfaced to the
human in the diff review.

## Loop rules

- **Scratch only.** The loop holds a scratch string seeded from the base
  snapshot. It has no handle to live document state. (Architecture invariant —
  see [`architecture.md`](architecture.md).)
- **Never auto-apply.** Reaching `compiled_clean` does **not** modify the live
  document. It produces a diff for human review.
- **Bounded.** `maxIters` caps self-correction (default `DEFAULT_MAX_ITERS`,
  currently 5).
- **Cancellable.** An `AbortSignal` (new request, user cancel, navigation)
  cleanly stops the run, aborts any in-flight model stream and compile, and emits
  `run_finished` with `cancelled`.
- **Timeouts.** Each model call and each compile has a timeout; a hung compile
  terminates/restarts the worker. A timeout becomes a normal error fed back to
  the model (if iterations remain) or stops the run.
- **Deterministic core, injected edges.** `runAgent` takes an injected
  `LanguageModelClient` and `AgentCompiler`, so the loop is unit-testable with a
  **fake model + fake compiler** — no real provider or WASM needed in core tests.
  This is a required testing seam, not a nicety.

## Context assembly

Each run assembles, at minimum:

- The current scratch **source** (line-numbered via `read_document`).
- The **user request**.
- On revision turns: the **diagnostics** from the last `check()`, so the model
  corrects against concrete errors.

By default the whole document is sent. For large documents a run can opt into
**retrieval mode** (`RunAgentOptions.context = { mode: "retrieval" }`, active
only above a size threshold): `read_document` then returns a BM25-selected view
with true full-document line numbers and explicit omitted-line markers, pinning
chunks that overlap the latest compile errors so self-correction always sees
the erroring region. Edits still apply against the full scratch — retrieval
only governs what the model *reads*.

## Event stream

`runAgent` is an `AsyncGenerator<AgentEvent>`. We stream **progress, tool calls,
diagnostics, and assistant text** — *not* raw model "reasoning," which not all
providers expose. Event types (`@galley/shared/agent-events.ts`):

| Event | Meaning |
| --- | --- |
| `run_started` | run id + base revision |
| `assistant_text` | incremental assistant message chunk |
| `tool_call` | model invoked a tool (name + args) |
| `tool_result` | tool returned (short summary) |
| `iteration` | entering self-correction iteration *i* of *max* |
| `diagnostics` | latest compile diagnostics |
| `edit_applied` / `edit_failed` | scratch edit succeeded / failed (with reasons) |
| `run_finished` | terminal, carries the `AgentRunOutcome` |
| `error` | unrecoverable error |

The UI renders these as a live, legible trace so the user trusts what the agent
is doing — which is most of why streaming matters here.

## Run consistency and completion

The in-app driver assigns a unique run ID and captures the text dependencies,
images and fonts before starting. Its isolated scratch compiler uses the selected
local/server/auto policy, including trusted package routing; local mode never
falls back to a server. A server check is identified in the trace. Stop cancels
only that run's compiler and immediately releases the composer. The chat keeps
the text a stopped or failed run already produced, and the prompt returns to the
composer unless something else was typed there. Unsent text stays with its chat,
in memory only.

Project reads and searches use the captured dependency snapshot with the active
scratch file overlaid, so they agree with `read_document`. Retrieval pins spans
only in their owning file and can include two bounded, read-only dependency error
excerpts. Compiler feedback retains file paths and repair hints.

`requireCompletion: true` allows a model to make several individually clean edits
before giving its final summary of fulfilled and unresolved parts. The in-app
driver enables this; bare callers retain the fast compile-clean stop by default.
The existing edit and total-turn limits still bound completion. Success always
reflects the last scratch check, including constraints, rather than an earlier
clean candidate in the same tool batch.

## Explicit context and optional project proposals

The composer defaults to active-file context. Choose approved project files or a
selected passage and inspect the passages before Send. All model file reads,
searches and bibliography access respect that scope. Selected-passage mode also
refuses edits outside its captured range. The full isolated project is still
compiled; dependency diagnostics may name files outside the model's read scope.
Limited context can reduce answer quality.

Conversation history is opt-in and reviewable: at most six prior messages and
12000 characters are resent to the currently selected model destination. New
sessions begin with no history. Private sessions remain in memory; per-project
retention and clearing affect optional conversation text, while audit and Undo
records remain in their separate stores. A chat that loses all its messages this
way is removed, unless it is open or still holds a draft or a run. The token cap
and the choice to include recent conversation are remembered per project on this
device.

A project keeps up to 30 chats and stores at most 4000 characters per message;
a shortened message says so. A new chat reuses an empty one, and asks before it
removes the oldest conversation from a full list. A deleted chat can be restored
for eight seconds while the panel stays open. Mention a file as `@/path.typ`, or
as `@"/my notes.typ"` when the path contains spaces.

In Auto mode a finished run waits at most 15 seconds for its restore point. When
that fails, or the draft did not compile cleanly or no longer fits the document,
the panel says why and leaves the draft for manual review.

An explicit project-editing opt-in additionally advertises `propose_files` for
bounded text `edit` and `create` operations. The tool stages an atomic batch in an
isolated project, compiles the complete candidate with the captured assets, and
returns final net file operations. Only approved existing files can be edited;
new files become readable within that draft. Nothing mutates the live project.
The finished draft must be sent to the existing unsigned multi-file mailbox and
manually accepted or rejected there as one conflict-aware transaction, including
when local Auto mode is enabled. Selection-only runs cannot enable this tool.

## Organize workspace

Open **Contents → Files → Organize workspace** or use the command palette.
This action covers the current project. **AI plan** uses a configured text
model. **Maintenance** also works without a model. Both require manual approval
for every file change, including in Auto mode.

1. Choose Minimal for moves and renames only, Structured for sections and
   folders, Book for chapters, Academic for papers, or Custom to give the
   planner specific instructions. Inspect the project context and provider
   destination before choosing **Suggest organization**.
2. Review individual destinations, clear unwanted suggestions and choose
   **Check changes** after editing the plan. This repeats the local
   transformation and compiler check without another model call. Compare the
   current and proposed file trees and expand each source change to inspect it.
3. For an independent copy, choose **Download original workspace (.tar)**.
   Accapo reads the archive back through the normal importer and checks the
   main path, all live text, project settings and asset bytes before download.
   By default the archive includes current source, settings and assets.
   To keep discussion threads, replies, authorship and local named versions
   too, select **Include comments, authorship and local version history in
   the download**. This may include private messages, author names and IDs,
   older drafts and historical assets. Accapo tests restoration on a private
   copy before downloading. Reimport creates fresh project, thread and message
   IDs. Treat imported names and author IDs as unverified. Asset types may
   be inferred. Sharing access, presence, session IDs, deleted files and a
   raw editing log are excluded.
4. **Apply organization** saves a complete local checkpoint in History and
   applies the reviewed batch together. **Undo organization** reverses the batch
   on the same file IDs while the revision is current. After another edit,
   compare the saved checkpoint in History. Reject or cancel to leave files alone.

### Maintain the structure as you write

Open **Maintenance** for a local check. Expand **Duplicate files** to compare
paths. Text matches must be identical and nonblank. Assets match by stored
SHA-256 and size. The check skips deleted, reserved and ambiguous paths and
does not load asset bytes. These groups are informational. Accapo never
merges or removes copies.

Choose **Set up ongoing checks** to configure your folders, filename style
and section length. You can also select **Remember this layout and check for
changes** before applying an AI plan. Accapo infers conventions from the
changes you kept, including any destination edits. It shows the resulting
preferences before approval. Undo affects files, leaving these preferences
in place. Use **Edit conventions → Forget and stop checks** to remove them.

- While the project is open, a local check runs after a one-second pause in
  editing. Look for a dot on Contents and counts in Files. No background
  request, compilation or file change is involved. Review suggestions to
  start the usual compiler checks and inspect the proposed changes.
- Checks suggest folders for loose images, bibliographies and Typst files
  with headings. They can suggest lowercase names with dashes or underscores
  inside the configured folders. They leave nested subfolders alone.
- By default a section of 150 or more lines in the main file is eligible for
  extraction. Choose a threshold from 20 to 2,000 or disable extraction.
  Checks skip ambiguous headings, section wrappers containing includes and
  single-section manuscripts without a preceding chapter include. Each pass
  suggests at most 32 changes.
- Saved preferences are scoped to this project and profile in this browser.
  They contain the preset, three folders, filename style and line threshold.
  They exclude prompts and source text. Projects opened only through a room
  link can use one-time checks. Permanent library deletion clears saved
  conventions for that project. To give an AI plan your preferences, select
  **Include saved conventions in this request** and inspect the context.
  Only headings meeting the saved minimum are offered for extraction then.

### Planner and verification contract

The agent package builds a reviewable inventory with visible paths, text
lengths, unique top-level Typst headings and the first 200 characters of each
Typst file. Binary contents and reserved project settings are excluded.
The inventory and response each have a 48,000-character limit. Custom
instructions add up to 2,000 characters. One tool-free model turn proposes up
to 32 moves and section extractions combined. Each move names a source and
destination. Each extraction also identifies an exact, unique heading line
starting with a single equals sign and whitespace at the left margin.

Accapo accepts a single JSON plan, including one fenced block, and can
resolve project-relative paths and an unambiguous heading without its leading
equals sign. It rejects ambiguous, incomplete or unapproved operations as a
batch. Validation errors identify the problem without showing raw model text.
**Retry AI plan** explicitly requests a smaller plan with the reviewed context.
**Use local suggestions** opens Maintenance without a model request.

Accapo constructs the text from the snapshot. It preserves the main path, file
extensions and moved file identities, extracts whole sections into new Typst
files, and updates recognized literal references including imports, includes,
images, bibliographies and data reads. Folders follow from paths. Colliding
destinations, unsafe names and recognized computed paths block the proposal.
Review custom loaders, aliases and files outside the main document carefully.
The scanner is lexical and the compile check only exercises the selected main.

Before compiling, Accapo reconstructs every original file from the proposed
text. The verifier consumes each generated include and repaired path at its
expected offset, restores the original literal spelling and compares the
entire result exactly. This covers inactive files, comments, whitespace,
line endings and reserved settings. It shares the planner's lexical rules
for recognizing paths. Every live asset must match its original size and
SHA-256 digest, even if the document never uses it.

Accapo also applies and undoes the batch on an isolated copy of the
collaborative document. It checks the main file, paths, IDs, text, deletion
flags and binary metadata in both directions. Undo moves newly extracted
files to the trash. Exact source offsets map unchanged text to its destination,
including repeated passages. Existing threads move in place with their replies,
status, timestamps and authors. A selection crossing a split or a rewritten
reference blocks the plan. The organizer keeps original text items between
changes and copies author identities onto moved text using distinct transient
peers. Unattributed text stays unattributed. Only newly generated includes
and reference repairs receive organization credit. Undo publishes the tested
inverse update, restoring the original selections and author ranges.

The live project retains its collaborative document and previous versions.
The separate History checkpoint records files and asset pointers. A later
file restore from History does not reconstruct historical collaboration
metadata. Use the optional archive for a portable snapshot of discussions
and attribution. It supports up to 1,000 threads, 10,000 messages, 64 authors
and 50,000 spans within 8 MiB of collaboration metadata and the existing
32 MiB history entry limit. If a thread belongs to a deleted file or the
archive cannot preserve a selection, the enriched download stops.

Both complete snapshots, including assets, follow the configured compiler
route. Server or Auto mode may send them to the configured compiler. The
isolated check requires clean compilation, matching warning messages and
matching SVG output across all pages, ignoring generated group tracking IDs.
It refuses incomplete renders, over 500 pages or over 32 Mi characters of SVG
per render. This checks rendered output only. It cannot certify PDF metadata,
future builds or behavior on different inputs.

The review stays in memory. An edit and a rename of the same file can occur
together, so the organizer validates text changes and renames separately
against the existing file proposal bounds and resolves them together against
the live snapshot. Permission and revision must still match after the
checkpoint. History references assets in local storage by hash. Keep the
downloaded archive for recovery outside this browser. Accapo repeats the
source, asset and rehearsal checks before merging the verified forward
update in one transaction. No proposal is sent to external agents or
automatically accepted.

## Who can apply an edit

Ask is the default. In-app Auto requires a project-specific choice and an
open project. It takes a checkpoint, records provenance and rechecks the
current text before changing it. If those checks fail the writer reviews the
proposal. The Ask control disarms Auto for the in-app and active paired
surfaces. A paired agent still needs its own signed project grant. Its
background option requires an open tab and expires after seven idle days.
A separately authorized hosted connector can operate with all tabs closed.
Manage that connection in Settings.

A writer can instead share a read-only snapshot of selected visible text
files in this tab for 5, 15 or 60 minutes. This declines a live editing request.
The paired client must use the existing read, list or search tools. It gets no
room, version, export, compile or proposal permission from the snapshot.
Revoke broader file and edit grants before choosing this option. Leaving
the project, disabling pairing, revoking the snapshot or reaching the expiry
ends this grant. Already delivered text cannot be recalled.
