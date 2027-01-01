# Use your own coding agent with Accapo

Accapo was previously called Galley. The existing `galley-mcp` command still works.

Open **Settings → Agent Access** (`/settings#agent-access`). Your client runs
the model under its own plan. Its provider can see the content you send.

- [Pair a local client](#pair-a-local-client) to use Codex or Claude Code with an open Accapo tab.
- [Use hosted MCP](#work-with-the-browser-closed) to connect over HTTP without installing a bridge.
- [Use one shared room](#quick-start) to work on a single shared project without pairing your library.

### Pair a local client

1. [Install the bridge](#1-install-the-galley-mcp-command) from your checkout.
   Keep the checkout in place. The command runs its TypeScript source.
2. In Agent Access, click **Enable until revoked**. Paste the private command
   into a terminal within ten minutes. Keep the tab open. When you see
   `paired and stored durably`, press Ctrl+C. The bridge waits for an MCP
   client on standard input, so it won't return to the shell on its own.
3. In the directory where you use your client, paste **one** registration
   command from Settings. These examples assume a development relay. Settings
   uses your actual relay and includes a local compiler when available.

```bash
codex mcp add accapo-local -- galley-mcp --sync ws://localhost:1234
```

```bash
claude mcp add accapo-local -- galley-mcp --sync ws://localhost:1234
```

The client starts the bridge itself on future launches. Keep the one-time
code out of client configuration. To replace an expired, unused code, select
**New code**. After a code was used, revoke and re-enable pairing. Revoking
clears the browser's file grants.

If the server cannot be reached when Accapo opens, the browser keeps the stored
pairing and tries again until the server answers.

### Check either connection

Restart the client and paste this prompt into chat.

> Use Accapo to call get_capabilities and list_projects. Tell me the connection mode and project names. Make no changes.

For local pairing, ask the agent to call `open_project` with the selected
project ID and approve access in Accapo. For hosted access, an empty list
usually means you still need to connect a project. With **Ask** selected,
try this next.

> Read the main file and propose a clearer opening sentence. Leave the change for me to review.

## Two ways to connect: local bridge or hosted connector

[Contract v2](mcp-v2-migration.md) defines 21 tools. Paired mode advertises all 21.
Room mode offers 13, plus `compile` and `preview_changes` with a compiler.
Hosted mode offers 13 to 19 depending on permissions, compiler, history and PDF services.
Only paired sessions with a working byte channel can upload assets in
`propose_changes`. Each project tool takes a `project` from `list_projects`.

| | Local bridge | Hosted connector |
| --- | --- | --- |
| What it is | A program on your machine (`galley-mcp`) | An address on your Accapo server (`https://<your-galley>/mcp`) |
| Made for | Coding agents that run on your machine: Claude Code, Codex, and the like | Chat apps that connect to a remote MCP server, from any device |
| Needs an Accapo tab open | Yes. The tab is the other end of the bridge | No |
| Who applies a change | Your browser, after your Accept (or its own auto-accept) | **Ask:** your browser, after your Accept the next time you open Accapo. **Auto:** the server, with nobody watching |
| Where your document lives | The bridge uses a relay. Storage depends on the deployment and your project choice. | Connecting a project keeps a server replica. Other projects may have independent server copies. |
| What the client presents | A room id you mint, or a one-time pairing code and then a key kept on your machine | An access token you create in Settings: shown once, expiring, revocable |
| Which projects it reaches | The one you scope it to or approve with `open_project`, one per run. Files of other projects you granted can still be read | Every project you connected |
| Extra workflows | Pairing adds library access, project creation, browser versions, reviewed restore, PDF export and saving artifacts locally | Inspect retained server checkpoints and export a PDF to an MCP client |
| Limits | Direct rooms have no history or PDF delivery | No browser library, named local saves, restore, binary upload or local filesystem access |
| Needs from the deployment | Nothing beyond the relay | Sign-in, and an operator who enabled it ([`self-host.md`](self-host.md#hosted-connector-connected-projects)) |
| How to undo an applied change | The checkpoint taken before it, in History | The server's checkpoint taken before it, in the project's History |

**Which one?** Use the local bridge for an agent running alongside your browser.
Use the hosted connector for an agent that needs to work while the browser is
closed. You can use both on the same project. A server copy alone grants no
connector access. Disconnecting an agent can leave the ordinary server copy intact.

| Project storage | What can be recovered on another device |
| --- | --- |
| Local only, including a signed-in deployment without copies or an opted-out project | Use a verified archive from the original browser. |
| Server text copy | Confirmed text. Transfer images and fonts separately in the archive. |
| Server copy with hosted assets | Confirmed text and successfully transferred assets. Check for incomplete transfers. |

Before clearing browser data, check the project’s current server confirmation and
follow the [device transfer walkthrough](device-transfer.md). The operator can
read server copies. [Storage configuration](self-host.md) describes the prerequisites.

### Work with the browser closed

In **Settings → Agent Access → Hosted connector**, create a token for your
client. Each token reaches **all connected projects**. For standard HTTP clients,
copy the hosted address and set the `Authorization` header to `Bearer` followed
by a space and your token. For a URL-only client, copy the private address
shown once after creation. Treat the entire URL as a password. Keep credentials
out of chat, shell history and version control.

To start new documents, select **Allow this new token to create
projects with the browser closed**. New projects are stored on the server
and start in Auto. All your hosted tokens can read and edit them. You can
change a project to Ask, disconnect it or revoke a token in Settings.

For an existing document, connect it and let the first sync finish. Keep
**Ask** for review on your next visit. Choose **Auto** only if you want
authorized edits applied while the browser is closed and the server supports it.

For Codex, set `ACCAPO_MCP_TOKEN` in the environment that starts the client.
In Bash or Zsh, you can enter the token privately for this shell session.
Paste the token when prompted and press Enter.

```bash
printf 'Accapo token> ' && read -rs ACCAPO_MCP_TOKEN && export ACCAPO_MCP_TOKEN && printf '\n'
```

Copy the **Hosted Codex command** from Settings or replace the example host below.
Start Codex from that same shell and [check the connection](#check-either-connection).
Future sessions also need the variable.

```bash
codex mcp add accapo-hosted --url https://your-accapo-host/mcp --bearer-token-env-var ACCAPO_MCP_TOKEN
```

Alternatively, use this Codex configuration.

```toml
[mcp_servers.accapo-hosted]
url = "https://your-accapo-host/mcp"
bearer_token_env_var = "ACCAPO_MCP_TOKEN"
```

Restart the client and check that `get_capabilities` reports `hosted`.
With creation permission, `create_project` accepts `{"name":"Book"}` and
returns a ready project with `/main.typ`. Pass its ID directly to `read_file`,
`preview_changes`, `propose_changes`, `compile` and `export_document`. Each
call can target a different project. Compile and PDF export require a server
compiler. Check the returned status before assuming an edit landed. File
imports and changes that fall back to review still need human acceptance.

After an interrupted creation, check `list_projects` first. Retry with the
original name and `resumeProjectId` set to the registered ID. This can
initialize an empty project created by that token and preserves existing text.

To look at the result where you asked for it: sign in to Accapo on that device.
Its Projects page lists your connected projects that live on another device
under **On the server**. One opens from its server copy, where you can read it,
fix a typo and accept or reject what is waiting. Hosted compile checks authorized
assets within its input budget. Resolve incomplete inputs before relying on output.

> **This is a how-to.** For the exhaustive reference, including every flag,
> control-mode detail and troubleshooting case, see
> [`mcp-kernel-setup.md`](mcp-kernel-setup.md). For the reasoning behind the
> design, see [ADR-0020](decisions/ADR-0020-mcp-local-kernel.md),
> [ADR-0021](decisions/ADR-0021-mcp-library-ops.md),
> [ADR-0023](decisions/ADR-0023-mcp-auto-accept-provenance.md) and
> [ADR-0026](decisions/ADR-0026-mcp-durable-pairing.md).

---

## What your agent can do

All three modes use these project tools. Compilation and preview require a
configured route. Pass a `projectId` from `list_projects` as `project` for every
row except `get_capabilities` and `list_projects`.

| Tool | What it does |
| --- | --- |
| `get_capabilities` | Inspect enabled tools, limits and connection mode. |
| `get_project` | Read the entrypoint, review mode and effective limits for an accessible live project. |
| `list_projects` | List the projects this session can reach. A kernel started on one room answers with a single project, `current`. |
| `list_files` | List the project's files. |
| `read_file` | Read any project file by exact path. Read-only. |
| `search_project` | Search for a case-insensitive literal string in project text. |
| `import_files` | Propose new text files, optionally converting Markdown or LaTeX into Typst. Always requires human approval. |
| `get_context` | Pull query-relevant excerpts across all files, with provenance. `matched: false` means the excerpts are unrelated. |
| `propose_changes` | Submit one edit or an atomic file set using an array of operations. |
| `get_proposal` | Look up a single or multi-file `proposalId` in the same project. |
| `preview_changes` | Compile proposed text operations or one pending proposal without publishing or accepting. |
| `check_document` | Check live writing goals, editorial markers and references, or inspect a pending edit for changed tokens. |
| `list_bibliography` | List compact BibTeX entries. Verify display keys against source before citing. |
| `semantic_search` | Rank related passages in one project without an external embedding service. |
| `compile` | Check live inputs through loopback, the paired browser preview or the hosted compiler. Pending proposals are excluded. Returns at most 100 diagnostics, errors first; when there were more, `data.diagnosticsTotal` counts them and `meta.truncated` is true. |

### Discovery and continuation

Read `get_capabilities` or `list_projects` → `data.capabilities` for the connection mode, compile route, upload
support and effective read limits. When paired, `get_capabilities` also returns
`relayConnected` and `openProject`, which is null until `open_project` succeeds and
then shows whether a browser is attached. A browser route still needs an available
preview. Hosted `list_files` → `data.mainFile` gives the live entrypoint or null.

Pass a returned `meta.nextCursor` unchanged as `cursor` on the next call with the
same arguments. This works for `list_projects`, `list_versions`, `get_version`,
`list_files`, `get_context` and searches on attached or hosted projects. Restart after changes to the collection.
Project and version metadata pages contain at most 200 entries. A full page
from an older browser may be incomplete with no continuation. Update that
browser before assuming the library is complete.

Context pages rank text files independently. Follow cursors for more files.
A partially ranked file may reappear. Check the truncation flags even on the
last page, since a single large file may exhaust the chunk budget. Use
`read_file` for its complete text within the configured byte limit.

### Search for literal text

Use `search_project` with `project` and `query`. Matching uses the editor's
case-insensitive substring search. Surrounding whitespace is trimmed and
punctuation is literal. In room, attached and hosted projects, each result
gives the path, one-based line and UTF-16 range from `from` to `to` (exclusive).
The snippet may be clipped. Each page covers up to one configured file listing
and 2 MiB of text, returning at most ten matching files with ten hits each.
Check `skipped`, `incomplete` and file-level `truncated`. The cursor advances
by file. Refine the query for more matches in a truncated file.
Unopened paired projects still use the browser's file-access grant and return
a text summary. Open the project for structured, paged results.

### Import files for review

Use `import_files` for inline text in an existing project. For example, to
convert a Markdown chapter and add a data file, send the following arguments.

```json
{
  "project": "current",
  "request": "Import the methods chapter and readings",
  "files": [
    {"path": "/methods.typ", "format": "markdown", "text": "# Methods"},
    {"path": "/data/readings.csv", "text": "day,value\n1,42\n"}
  ]
}
```

Omit `format` or use `text` for unchanged content. Use `markdown` or `latex`
with a new `.typ` destination for offline conversion. Inspect `warnings` and
the diff for lost constructs. The limit is 32 files and 512 KiB of UTF-8
input combined, subject to the hosted 1 MiB request envelope. Unsafe,
duplicate or occupied destinations block the whole batch. A valid batch
creates one pending proposal **even in Auto**. Review it in Accapo and use
`get_proposal` to follow it. `preview_changes` with the ID checks the
current entrypoint, so an unreferenced new file may never be compiled.
The tool cannot open local paths, unpack ZIPs or upload binary files. Use
Accapo's project importer for archives.

### Inspect versions and export PDFs

Paired and hosted clients share four more names. Check `list_projects.capabilities`
for `historySourcesConfigured` and `pdfExport`. A configured source can be offline.

- `list_versions` returns browser named versions when paired. Hosted connections
  list retained relay snapshots and pre-Auto checkpoints from the connector
  activity history, newest first. A project connection gives access to retained text, which
  can include content deleted from the live project before you connected it.
  Check `incomplete` and `unavailable` before assuming there is no history.
- Pass the returned opaque ID as `versionId` to `get_version`. Supply `path` for text. Listings are paged at up to 200 entries. Hosted reads
  cover non-reserved text files in pages of 24,000 UTF-16 code units. For a longer
  file, repeat the call with the same `path` and `meta.nextCursor` as `cursor`, then
  join the pages. Paired reads stop at that size and refuse `path` with `cursor`. No
  checkpoint is restored by these calls. Reviewed restore is paired only.
- `export_document` uses the live project. Paired mode returns a local artifact
  handle. Call `export_document` again with `delivery: "save"`, `project`, `hash` and an absolute path to a new `.pdf` file in `destPath`. The bridge holds the most recent exports, so save one before you make many more. Hosted mode returns a metadata text block and an
  embedded MCP resource containing the PDF, with a SHA-256 URI. Use a client
  that can save embedded resources. The connector creates no public download
  link or persistent PDF. A client or its model provider may retain the file.
  A hosted export requires the server compiler. The PDF limit is 4 MiB,
  the input asset budget is 4 MiB and the encoded input limit is 8 MiB.
  On `stale_export`, export again after edits settle. On `compile_failed`,
  call `compile` for diagnostics.

### Choose the shortest useful edit workflow

For a known file, start with `read_file`. If only the phrase is known, use
`search_project` to locate it first. Preview the intended change with
`preview_changes` when available. Run `compile` separately when you need
diagnostics for the live project. Use `get_context`, `list_files` and
`check_document` when the task needs wider coverage.

Each hosted project call syncs a fresh replica. Avoid redundant reads on
large projects. Local sessions keep a replica while connected.

To reproduce the comparison, run
`pnpm -C apps/mcp exec tsx scripts/benchmark.mjs` from the repository root.
It starts a disposable relay, creates 100 synthetic files and runs the same
two workflows in each configuration. Each pair of measurements gives the
median and p95 over 20 runs after one warm-up. Relay bytes count WebSocket
payloads at the adapter. Content bytes count serialized MCP content blocks.
The benchmark uses an in-memory SDK transport, simulated grants and browser
approval, and a real Typst compiler. Workflow duration sums SDK calls and
excludes benchmark checks, external client and model time. Run on a trusted
network. The benchmark connects over loopback, but the relay listens on the
system default interfaces until the script exits.

### Check and revise drafts

1. Read the current file. Call `preview_changes` with the full draft. For example, this call edits one title in room mode.

   ```json
   {"project":"current","ops":[{"kind":"edit","path":"/main.typ","edits":[{"search":"= Draft","replace":"= Report"}]}]}
   ```

2. Check for `target: "scratch"`, `status: "checked"` and `ok: true`. On errors, revise the complete operations against the **original live source** and preview again. No intermediate proposal, new model call or automatic retry is created by Accapo.
3. Submit the same `ops` once with `propose_changes`, a `request` title and the returned `previewId`. The optional ID checks the current project and operations at submission. It grants no permissions and cannot guarantee that a later Accept will compile. If stale, reread and preview again.
4. To check a pending proposal, pass its `proposalId` instead of `ops`. This checks how it would apply now. It leaves the original proposal pending. Never resubmit it just to validate it.

The preview supports edits, text creation, moves and deletion. It needs a live main file, at most 500 live files and up to 8,388,608 UTF-16 code units of source and paths. New binary uploads are excluded. Hosted builds verify existing assets within the 4 MiB asset budget. Room mode needs a text-only project and loopback compiler. Paired mode uses loopback for text when configured. Otherwise the updated browser can run an isolated local worker, including for projects with assets. The browser route sends draft operations or a proposal ID through the paired control relay, with a 16 KiB request limit and a 4 MiB browser input budget. Package availability can differ from a managed compiler. Missing inputs or an unavailable compiler give no passing ID.

### Search and inspect source

`semantic_search` ranks visible Typst, Markdown and plain text passages within a single project using TF-IDF and latent semantic analysis. The connector learns associations from each window, which must contain at least one query term. It stores no index and calls no embedding provider. Accapo's opt-in cross-project embedding search remains separate. Follow `nextCursor` for more windows of up to 64 text files, 48 passages and 57,600 UTF-16 units. Each window returns its top five matches by default, up to eight. Scores are local to the window. `start` is a UTF-16 offset.

Use `check_document` with optional `goals` containing `minWords`, `maxWords`, `requiredSections` or `forbiddenWords` for the main file. The scan covers one listing, up to 100 text reads and 1 MiB of source. Check `data.incomplete` and `meta.truncated`. A null reference result means insufficient coverage. With `proposalId` instead of goals, the tool highlights token changes in stored edits, including signed quantities, citation keys and English obligation words. It cannot verify facts or detect reordered quantities.

`list_bibliography` summarizes BibTeX. Display entries may be deduplicated and keys renamed. Reference checks use the original keys. Hayagriva YAML is excluded. Paired mode retains the browser's read-granted library lookup. Other modes scan up to 20 bibliography files and 400,000 characters within their source budget.

### Propose, review and verify

Ask is the default. Review the diff in Accapo and choose **Accept** or
**Reject**. Save the returned `proposalId`. For `pending_review`,
`pending_review_unwatched` or an `unconfirmed` error with an ID, call
`get_proposal` with that ID and project. Its verdict is `pending`,
`accepted`, `rejected` or `unknown`. An unknown ID may be expired or still
replicating. Never resubmit solely because confirmation is missing. If no ID
was returned, inspect History and the document first.

A compile result with `target` set to `live` describes the project visible to
that compiler. Use `preview_changes` for a pending proposal and compile again after
acceptance. Resolve `incomplete_inputs` before relying on a build. Loopback
requires a text-only project. Use browser preview for local assets, or enable
asset storage for hosted compilation.

Rename and delete bind the original file ID and text or binary hash. Replacing
or changing the source invalidates the whole set. Reject older unbound
move/delete proposals and request fresh ones. Update the browser and MCP
together. An older browser lacks these manual review checks. Local signed
target guards use signature v3. Unaffected signatures retain v2.

Hosted Auto checks authorization and the replica again after saving its
checkpoint and activity record. A changed replica stops the apply. Read the
current state before retrying a conflict.

You can opt into **auto-accept** per grant if you want the loop to run unattended.
It is off by default, never available to a viewer, and when armed each applied
proposal is preceded by a revertable checkpoint, recorded in a durable audit
trail, and flanked by an always-visible banner with a kill switch.

---

## Quick start

Use this route for **one shared room**. Skip it if you already paired or connected over HTTP.

You need a running Accapo, a running sync relay (`ws://localhost:1234` in local
dev), a project open in the browser, and a checkout of this repo.

### 1. Install the `galley-mcp` command

The kernel ships as this repo's `galley-mcp` bin, but it is not published to npm
yet, so a fresh machine has no such command. Install it once from your checkout:

```bash
pnpm install --frozen-lockfile && (cd apps/mcp && pnpm link --global) && galley-mcp --help
```

If pnpm reports it has no global bin directory, run `pnpm setup` once (it creates
that directory and adds it to your PATH), then repeat the link. If you would
rather not touch pnpm's global state, a plain symlink works just as well:

```bash
ln -s "$PWD/apps/mcp/bin/galley-mcp.mjs" /usr/local/bin/galley-mcp
```

Either way, `galley-mcp --help` should now work from any directory. The bin runs
the TypeScript source through tsx rather than a build output, so it never goes
stale after a `git pull`.

> Prefer not to install anything? Every command below also works as
> `pnpm -C /path/to/galley --filter @galley/mcp start -- …` with the same flags.
> Use `-C` with an absolute path rather than `--filter` alone, because your MCP
> client will not spawn the kernel with this repo as its working directory.

### 2. Mint a room

Open your project in Accapo and click **Share**. This upgrades the local session
to a shared room and shows a join link:

```
https://<your-galley-host>/join/share-1b2c3d4e-...
```

The **room id** is the segment after `/join/`. Copy it.

The **sync URL** is the relay your browser already uses: `ws://localhost:1234` in
local dev. On a deployed instance it is whatever the operator configured, which
is often a path such as `wss://<your-host>/sync` rather than a port.

You do not have to work it out. Every command below accepts `--url` in place of
`--sync`: pass the address you open Accapo at, for example
`--url https://galley.example.com`, and the kernel reads the relay from that
site's own `/config.js`, the same file your browser reads.

> Room ids are capabilities, not names. Anyone holding one can reach that
> project. Treat them like passwords, and keep them out of shared logs and chat.

### 3. Register the kernel with your client

**Claude Code:**

```bash
claude mcp add galley -- galley-mcp \
  --sync ws://localhost:1234 --room share-1b2c3d4e-... --file /main.typ
```

Confirm with `claude mcp list`.

**Codex:**

```bash
codex mcp add galley -- galley-mcp \
  --sync ws://localhost:1234 --room share-1b2c3d4e-... --file /main.typ
```

Confirm with `codex mcp list`. Or write it into `~/.codex/config.toml` by hand:

```toml
[mcp_servers.galley]
command = "galley-mcp"
args = [
  "--sync", "ws://localhost:1234",
  "--room", "share-1b2c3d4e-...",
  "--file", "/main.typ",
]
```

**Claude Desktop:** add the equivalent `mcpServers` block to
`claude_desktop_config.json` (on macOS,
`~/Library/Application Support/Claude/claude_desktop_config.json`) and restart.

> Register it as a **stdio** server, which is a command your client spawns
> locally. The "Add custom connector" dialog on claude.ai is for remote servers
> and wants an `https://` URL. It will reject this, and the `wss://` sync URL is
> the relay, not an MCP endpoint.

### 4. Work

Ask your agent to read the document and suggest something. Its proposals show up
in Accapo as review cards. You accept or reject them.

Keep the Accapo tab open. The kernel mirrors what the browser is syncing, so a
closed tab means nothing replicates.

---

## Letting the agent choose the project

Per-project mode scopes the kernel to one room you minted by hand. **Control
mode** instead lets the agent list your library and ask to open something.

Enable it in **Settings → Agent Access**, which is off by default. Accapo mints a
persistent control room and shows a pairing command carrying a **one-time
code** that expires in 10 minutes. Keep the code private. The kernel uses it
to run an authenticated ECDH handshake and receives the real key over a sealed,
forward-secret channel, so the long-lived key never appears in argv, shell
history, or process listings.

```bash
galley-mcp --sync ws://localhost:1234 --pairing-code <code>
```

After a successful handshake the kernel stores the pairing under
`${XDG_STATE_HOME:-$HOME/.local/state}/galley/kernel/pairing.json`, so later runs
need no re-paste. Omit the code when you resume. A save that fails keeps the previous pairing. After Revoke and re-enable, pass
the new code to replace the saved pairing.

Three things stay under your control:

- **Listing is metadata only.** `list_projects` returns ids, names and
  timestamps along with connection capabilities.
- **The tool list never changes.** Configured tools are visible from the start. One
  that needs an open project answers `no_project_attached` until you approve
  `open_project` for it, instead of appearing later.
- **Reading requires a per-project grant.** `search_project`, `list_files`,
  `read_file` and `list_bibliography` answer only for projects where you clicked
  **"Allow file access until revoked"** or approved project access. The default
  is zero grants.
- **Approve project access once.** The first `open_project` for a new scope shows
  one dialog for file access, Ask/Auto review mode, and optional background access.
  Ask is the default; background access starts off. Matching approved grants are
  reused on reconnect and reload. Revoke or changed access requires approval again.
  One project per kernel run; reopening that same project succeeds without a prompt.

`create_project` returns `projectPath` and `nextAction: "open_project"`. You do
not have to open the project yourself: when `open_project` names a project that
is not the one on screen, the paired tab shows the approval dialog over whatever
it has open and, on approval, switches to that project
([ADR-0032](decisions/ADR-0032-mcp-open-switches-project.md)). Denying leaves the
tab where it was. `status: "open_required"` now only appears when Accapo could
not make the switch itself.

Binary uploads require a compatible web app and sync relay. The kernel checks
the browser's `galley-blob-v1` capability before sending bytes. An older browser
returns `binary_protocol_unsupported` with an update/reload instruction, without
publishing a partial proposal. Failed transfers release their reservations.

---

## Security in short

- **stdio, not a network service.** The kernel reaches only the user who spawned
  it. There is no port to expose and nothing to authenticate against.
- **The kernel invents no access.** It joins rooms whose unguessable ids the
  browser minted. It cannot enumerate, guess, or widen scope.
- **`--compile-url` must be loopback.** The kernel POSTs your document there on
  every compile, so a non-loopback URL is refused outright to prevent
  exfiltration.
- **Pairing and file grants persist until revoked.** Revoke tears down
  the responder, clears file grants and destroys the key. The next Enable mints a fresh room, key and
  code.

The full trust boundaries are in [`security-model.md`](security-model.md).

---

## If it does not work

| What you see | What it means |
| --- | --- |
| `file_not_found` naming the path | The shared project has no file at the `--file` path. Restart the bridge with the right one. |
| `relay_unreachable` | The sync relay is not running, or `--sync` names another one. |
| `project_not_ready` | The room is still syncing, or it is empty: check that the project is shared and `--room` is current. The kernel keeps running, so the next call works once the file syncs. |
| `the saved pairing at … cannot be used on this machine` | The pairing file is damaged, unreadable or was copied without its key. Pair again with a new code. |
| `the saved pairing belongs to the relay at …` | The bridge keeps one pairing, and it was made on another address than `--sync` or `--url` names. Start with that address, or pair again to replace it. |
| HTTP 503 `unavailable` from the hosted connector | The server cannot read its token records right now. The token is still good: retry shortly. |
| `no responder answered '<op>' within …ms` | Agent Access is not enabled in the tab, or you revoked and the room id changed. |
| `the responder refused this request` | The browser declined. You rejected the confirmation, or named a project that is not in the library. |
| `… has not granted file access for project …` | Grant it in Settings → Agent Access, per project. |
| `--compile-url must be a loopback URL …` | Point it at `localhost`, `127.0.0.0/8` or `::1`. |
| A flag error at startup | The kernel fails loud and names the exact flag. |

Every human-facing message goes to **stderr**; stdout carries the MCP protocol
exclusively, so log noise never corrupts the stream.

Longer diagnoses live in
[`mcp-kernel-setup.md`](mcp-kernel-setup.md#troubleshooting).

### Hosted project builds with assets

The hosted connector's `compile` tool resolves only binary pointers in the
currently authorized connected project's snapshot. Bytes come from the relay's
registered-room hosted blob channel, never a direct read of relay files. Each
asset is checked against its declared SHA-256 and length. Inputs are short-lived:
a 4 MiB aggregate asset budget, a 10-second retrieval deadline and the existing
8 MiB encoded compile-request ceiling apply. Binary data uses the same base64
wire contract as browser remote compilation.

An unavailable, corrupt or unconfigured asset returns `status: incomplete_inputs`
with its project path and reason. This is separate from Typst syntax/layout
errors; the connector does not claim that a text-only build proves an illustrated
project will publish. Hosted storage must be enabled and the browser must finish
copying the referenced assets before it closes. Text-only projects keep the same
compile behavior.
