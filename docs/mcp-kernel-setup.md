# Connecting an MCP client to Accapo (the local kernel)

The local bridge runs as `galley-mcp` over stdio. Choose one access preset
for each launch. Both use the same local server and the browser's sync relay.

| Goal | Start in Accapo | Bridge arguments |
| --- | --- | --- |
| Work on one project | Share in the editor | `--sync <relay> --room <room-id> --file /main.typ` |
| Browse the library | Settings → Agent Access | `--sync <relay> --pairing-code <code>` once |
| Resume the paired library | Keep Agent Access enabled | `--sync <relay>` on the same computer |

Use `--url <site>` in place of `--sync <relay>` for site discovery. A direct
room leaves the saved pairing untouched. Either preset accepts lower read
limits with `--max-file-bytes`, `--max-list-entries` and `--default-context-chars`.
Use `get_capabilities` to check the selected mode and limits without reading files.
For a remote client or access with the browser closed, see the
[hosted connector](mcp.md#two-ways-to-connect-local-bridge-or-hosted-connector).

> Deep dives: [ADR-0020](decisions/ADR-0020-mcp-local-kernel.md) (the local
> kernel: sync-room peer + pending-proposal mailbox),
> [ADR-0021](decisions/ADR-0021-mcp-library-ops.md) (the browser-mediated Agent
> Access control room), and
> [ADR-0023](decisions/ADR-0023-mcp-auto-accept-provenance.md) (authenticated
> proposal provenance + opt-in auto-accept). This page is the *how-to*; the ADRs
> are the *why*.

---

## Prerequisites

- **A running Accapo instance** — local dev (`pnpm dev`) or a deployed one. Open
  it in a browser; that browser tab is what the kernel talks to.
- **A running sync relay.** Accapo's collaboration features and the kernel both
  ride the `apps/sync` relay. In local dev it listens on **`ws://localhost:1234`**
  by default (see [`server-and-collaboration.md`](server-and-collaboration.md)).
  In the co-located self-host profile the relay is reachable at
  `ws(s)://<your-galley-host>:1234`.
- **A project to work on**, open in that browser tab.
- **An MCP client** (e.g. Claude Code) that can launch a local stdio MCP server.
- The repo checked out, and the kernel's `galley-mcp` bin installed from it
  (once per machine): `cd apps/mcp && pnpm link --global`, preceded by
  `pnpm setup` if pnpm has no global bin directory, or a plain symlink of
  `apps/mcp/bin/galley-mcp.mjs` onto your PATH. The package is not published to
  npm yet, so without this step there is no `galley-mcp` command. Every command
  below also works as `pnpm -C <path-to-galley> --filter @galley/mcp start -- …`
  if you would rather install nothing — use `-C` with an absolute path, because
  an MCP client will not spawn the kernel with the repo as its working
  directory. See [`mcp.md`](mcp.md#1-install-the-galley-mcp-command).

> **Room ids are capabilities.** Both the share-room id (per-project mode) and
> the control-room id (control mode) are unguessable secrets minted by the
> browser. Anyone holding one can reach that scope — treat them like passwords.
> Don't paste them into shared logs or chat.

---

## Per-project mode (the primary flow)

The kernel joins **one shared project room**. Reads span the whole project; the
agent submits one edit or an atomic file set through `propose_changes`. A proposal never edits
the document directly: it is **published for review** as a card in Accapo (a
multi-file set lands all-or-nothing). By default it waits for a human **Accept**;
when **auto-accept** is armed (see below) a signed proposal applies automatically.
The tool **response reports the honest disposition** — `status:"applied"` once the
change has landed, `"rejected"` if a human rejected it, or `"pending_review"` when
no verdict has arrived yet (re-read with `read_file` / `list_files` to confirm)
— rather than assuming every proposal waits for a click.

### 1. Share the project to mint a room id

In Accapo, with your project open, click **Share** (the `Share` button, top of
the project shell). This live-upgrades the local session to a shared room and
shows a join link in the Share popover, labeled *"Anyone with this link can
edit"*. Copy that link.

### 2. Extract the room id and the sync URL

The join link has the form:

```
https://<your-galley-host>/join/<room-id>
```

The **room id** is the path segment after `/join/`. For example, from
`https://galley.example/join/share-1b2c3d4e-...` the room id is
`share-1b2c3d4e-...`.

The **sync URL** is the relay your browser uses — by default the same host on
port `1234`: `ws://localhost:1234` in local dev, or
`wss://<your-galley-host>:1234` for a deployed HTTPS instance. (If your Accapo
build sets a custom relay via `VITE_GALLEY_SYNC_URL`, or the share link carries
an explicit `?sync=…` override, use that exact value instead.)

**Or let the kernel find it.** Pass `--url <the address you open Accapo at>` in
place of `--sync`, in any mode (env fallback `GALLEY_MCP_URL`). The kernel fetches
that site's `/config.js`, the runtime config the browser itself reads, and uses
the `syncUrl` it declares; a site that declares none gets the same-host port
`1234` default. Only the relay address is taken from the site. The compile URL
is not: `--compile-url` stays loopback-only and explicit. An `https://` site may
not point the kernel at a cleartext `ws://` relay, and `--url` and `--sync` are
mutually exclusive.

The **file path** is the project-relative path of the file you want the agent
scoped to, with a leading slash — e.g. `/main.typ`. (If you omit the leading
slash the kernel adds one for you.)

### 3. Start the kernel

```bash
pnpm --filter @galley/mcp start -- \
  --sync ws://localhost:1234 \
  --room <room-id> \
  --file /main.typ \
  [--compile-url http://localhost:3001]
```

- `--sync` — the sync relay WebSocket URL (`ws://` or `wss://`).
- `--room` — the room id you extracted from the Share link.
- `--file` — the project's main file (leading slash). The kernel waits for it
  to replicate before answering, and compiles it alone when the project has
  no valid multi-file input.
- `--compile-url` — **optional**; enables the `compile` tool by POSTing the
  document to a **loopback-only** compile service (default `http://localhost:3001`,
  see [`server-side-compile.md`](server-side-compile.md)). The kernel **refuses**
  any non-loopback URL because it would exfiltrate your document on every
  compile.

Env fallbacks exist for every flag (`GALLEY_MCP_SYNC`, `GALLEY_MCP_ROOM`,
`GALLEY_MCP_FILE`, `GALLEY_MCP_COMPILE_URL`); flags win over env. Run
`pnpm --filter @galley/mcp start -- --help` to print the kernel's own usage.

The kernel starts serving MCP at once, before the file has replicated, so your
client can connect and list the tools even if the Accapo tab is not open yet.
Only operations that use the document wait for the file. If the file has
not arrived, check Share, the relay and the file path before retrying.
The startup message on stderr identifies the room by a fingerprint and
reports the compiler route.

### 4. Connect your MCP client

The kernel is a **local stdio server**: a command your client spawns on your
machine, not a hosted endpoint.

> **Not the "Add custom connector" dialog.** claude.ai and Claude Desktop's
> *Settings → Connectors → Add custom connector* flow is for **remote** MCP
> servers and demands an `https://` URL — it will reject the kernel's command
> (and the `wss://` sync URL is the relay, not an MCP endpoint). Register the
> kernel as a **stdio** server instead, by one of the two methods below.

For **Claude Code**, replace the example relay and room ID with yours.
For **Codex**, change the first word to `codex`.

```bash
claude mcp add accapo-room -- galley-mcp --sync ws://localhost:1234 --room share-1b2c3d4e-... --file /main.typ
```

Alternatively, use this JSON. If the client cannot find `galley-mcp`, use
its absolute path from `command -v galley-mcp`.

```json
{
  "mcpServers": {
    "accapo-room": {
      "command": "galley-mcp",
      "args": [
        "--sync", "ws://localhost:1234",
        "--room", "share-1b2c3d4e-...",
        "--file", "/main.typ"
      ]
    }
  }
}
```

For **Claude Desktop**, add the same `mcpServers` block to
`claude_desktop_config.json` (macOS:
`~/Library/Application Support/Claude/claude_desktop_config.json`) and restart
the app.

> stdout carries the MCP protocol **exclusively** — every human-facing message
> goes to stderr — so your client can launch the kernel directly without log
> noise corrupting the stream.

### 5. The project tools

The local bridge implements [contract v2](mcp-v2-migration.md).
In room mode, `compile` and `preview_changes` appear only with a compiler.
Each tool below except `get_capabilities` and `list_projects` takes
a `project`, the `projectId` that `list_projects`
returned. In this mode there is exactly one, `current`.

| Tool | What it does |
| --- | --- |
| `get_capabilities` | Inspect enabled tools, limits and connection mode. |
| `get_project` | Read the entrypoint, review mode and effective limits for an accessible live project. |
| `list_projects` | The one project this kernel was started on: `{ projectId: "current", mainFile }`. |
| `list_files` | List the project's files. |
| `read_file` | Read any project file by exact path (read-only). |
| `search_project` | Literal text matches, with file cursors and UTF-16 offsets. |
| `import_files` | Add text files as one pending human review. See [formats and limits](mcp.md#import-files-for-review). |
| `get_context` | Query-relevant excerpts across all files, with provenance. `matched: false` when nothing fits the query. |
| `propose_changes` | Submit one edit or an atomic file set for review. |
| `get_proposal` | Read the current verdict by project and proposal ID. |
| `preview_changes` | Compile proposed text operations or one pending proposal without publishing or accepting. |
| `check_document` | Check live writing goals, editorial markers and references, or inspect a pending edit for changed tokens. |
| `list_bibliography` | List compact BibTeX entries. Verify display keys against source before citing. |
| `semantic_search` | Rank related passages in one project without an external embedding service. |
| `compile` | Check live text via loopback (`--compile-url`). Paired mode can also use browser preview when loopback is absent. |

See [discovery and continuation](mcp.md#discovery-and-continuation) for
`capabilities`, cursors and limits. The live `compile` tool excludes pending proposals. See
[check and revise drafts](mcp.md#check-and-revise-drafts) for scratch checks,
control-channel limits and the optional `previewId` proposal precondition.

**The Accept gate is mandatory.** `propose_changes` prepares edits on a scratch copy and publishes a pending proposal. In Accapo the proposal appears as a review card (a
multi-file set shows one read-only diff per file under a single **Accept all** /
**Reject**); a human decides. Accept applies it to the live CRDT — a multi-file
set lands atomically and never overwrites edits made meanwhile (a conflict
surfaces and the set stays pending); reject discards it. The agent cannot bypass
this.

The shared `propose_changes` operations are create, edit, rename and delete.
Rename and delete capture the original identity and content for conflict
checks. Each set allows 32 operations and 7 MiB of text including bases,
new text and edit blocks, leaving space for relay framing and metadata.
Paired byte channels additionally accept `create-binary` and
`create-binary-path`. The 64 MiB combined binary limit is checked before
reading local sources. The kernel refuses files that change size during
the read. Use safe, absolute project paths outside `/.galley`.

---

## Control mode (list projects from the kernel)

The paired bridge lists library metadata. Reading files requires a grant for
each project. The first request to open a project under a new access scope
requires approval. Opening it attaches the bridge to that project's room.

### 1. Enable Agent Access in the browser

Open **Settings → Agent Access** and click **Enable until revoked**.
The browser creates a control room and response key, then displays a
copyable **pairing command** carrying a **one-time pairing code** (B2,
[ADR-0026](./decisions/ADR-0026-mcp-durable-pairing.md)). Keep the code private until it expires.

```
galley-mcp --sync <sync-url> --pairing-code <code>
```

Click **Copy**. (The command starts with `galley-mcp`; install that bin once as
described in Prerequisites, or replace the leading word with
`pnpm -C <path-to-galley> --filter @galley/mcp start --`.) The code is **one-time** and **expires in
10 minutes**. When the kernel runs, it derives a temporary pairing room + keys
from the code (HKDF), proves it knows the code (a MAC, never the code itself), and
runs an authenticated **ephemeral-ECDH** exchange to receive the control room +
response key over an **AES-256-GCM-sealed, forward-secret** channel — so the
long-lived response key **never rides in argv** (shell history / process listings /
logs), and even a recorded handshake plus a later code leak cannot recover it. When the deployment exposes a **loopback** compile service
(e.g. the `docker-compose.compile.yml` overlay serving
`http://127.0.0.1:3001/compile`), the copied command **auto-includes
`--compile-url`**; a remote/absent compile URL is omitted (the kernel only POSTs
the document to a loopback service), and you can still add `--compile-url` by
hand. The code is bearer material for its 10-minute, one-time window; once the
kernel pairs (or 10 minutes pass) it is inert. The browser stores the pairing until you revoke it. Closing the tab pauses
the responder. Reopening Accapo resumes access.

**Durable pairing.** After a successful handshake the kernel stores the obtained
room, key and relay under `${XDG_STATE_HOME:-$HOME/.local/state}/galley/kernel/pairing.json`
(dir 0700, file 0600, integrity-MAC'd with a local-only key so a copied file fails
on another machine). **Later kernel runs need no re-paste.** Run `galley-mcp
--sync <url>` with the address you paired on and omit the code from flags and the environment. After Revoke and
re-enable, launch with the new pairing code. A successful handshake replaces the
previous pairing.

### 2. Start the kernel in control mode

Run the private command from Agent Access in a terminal once. Wait for
`paired and stored durably` before pressing Ctrl+C. If saving fails, fix the
state directory permissions and pair again with a fresh code.

Direct room arguments cannot be combined with pairing credentials. A fresh
code takes precedence over a saved pairing or legacy room and key. Mixing
a fresh code with legacy credentials produces a warning. Legacy credentials
alone are used in memory for that run.

After a successful handshake, omit `--pairing-code` and its value from
subsequent runs. A resumed bridge can list tools while the browser is
offline. Open Accapo with Agent Access enabled to answer project requests.

### 3. Connect your MCP client and use the control tools

Run the Codex or Claude Code registration command in Agent Access, then
restart the client. The command keeps the relay and optional compiler settings
and omits the one-time code. See [examples and a test prompt](mcp.md#pair-a-local-client).

The tool list is **static**: every tool below, and every
project tool from per-project step 5, is listed from the start and stays
listed. Each project-scoped tool takes a `project`, the `projectId` from
`list_projects`. The control tools are:

| Tool | What it does |
| --- | --- |
| `list_projects` | The browser returns its projects' metadata (id, name, lastModified). |
| `create_project` | Creates an empty library project and returns its `projectPath` plus `nextAction: "open_project"`. It does not navigate or share files. |
| `list_versions` | One project's named-version metadata (no file contents). |
| `get_version` | Page through a named version's files and read text under the browser grant. |
| `request_restore` | Ask the browser to prepare a restore for human review. |
| `open_project` | Asks the browser to open a project. The person approves in one dialog; if the project is not on screen, approving also switches the tab to it. The browser then mints a share room (plus a per-grant `grantId` for proposal provenance) and the kernel joins it. |
| `search_project` | Searches a **file-access-granted** project's files for literal text (see step 4). |
| `list_files`, `read_file` | For the open project they answer from the kernel's own replica, as in per-project mode. For any other **granted** project they answer through the browser (paged paths or complete raw text up to 24,000 UTF-16 units and the configured byte limit). Update older browsers that can only return numbered previews. Open the project for larger reads. |
| `export_document` | Ask the browser for the open project's compiled PDF, then write it to local disk. |
| `list_bibliography` | Lists a **granted** project's bibliography — every `.bib` file, de-duplicated, as compact one-line entries (read-only). Prefer it over `read_file` for a bibliography, which is often too large to read whole. Only BibTeX `.bib`, **not** Hayagriva `.yml`. |

**Approve project access once.** The first `open_project` for a new access scope shows one dialog
that combines access to all project files, Ask/Auto mode, and optional background
access. Ask is the default and background access starts off. A matching approved
grant is reused across reconnects and reloads; its saved MAC is checked before
deciding whether another prompt is needed. Revoke, a new project, or a changed
scope requires a fresh approval.

**The tab follows the request.** The dialog appears in the paired tab whatever
that tab is showing: another project, the Projects page or Settings. It names the
requested project and says the tab will switch; approving switches it, denying
leaves it where it was ([ADR-0032](./decisions/ADR-0032-mcp-open-switches-project.md)).
`status: "open_required"` with a `projectPath` remains only as the fallback for
when Accapo could not make the switch itself.

It's limited to one open project per kernel run. Before `open_project`
succeeds, `get_project`, `import_files`, `preview_changes`, `check_document`, `semantic_search`, `get_context`, `propose_changes`, `get_proposal`, `compile` and
`export_document` answer `status: "no_project_attached"`; afterwards they
answer for that project, and for any other project they answer
`status: "already_open"`. Reopening the same project returns
`status: "opened", reused: true`; switching projects requires a new kernel.
Nothing is retired when a project opens: `search_project`, `list_bibliography`
and the version tools keep answering for every granted project.

**Opt-in auto-accept (off by default).** Each `open_project` mints a per-grant
`grantId` that binds proposal **provenance**: the kernel HMAC-signs every proposal
it publishes and the browser verifies it. By default every proposal still waits for
your manual **Accept**. You may *arm* **auto-accept** for a room (per-grant, OFF by
default, never for a viewer): signed, conflict-clean proposals then apply without a
click — each preceded by a revertable **checkpoint** and recorded in a durable
**audit trail**. An always-visible **"Auto-accept ON"** banner offers an instant
**kill-switch**, and the grant **re-binds across a page reload** so a reloaded tab
is never silently stranded. See
[ADR-0023](decisions/ADR-0023-mcp-auto-accept-provenance.md) for the design.

### 4. Grant file access per project (the read-only tools)

Pairing alone is **metadata-only**: `search_project`, `list_files`, and
`read_file` answer **only for projects you explicitly granted file access**,
and every call must name a `project`, a `projectId` from `list_projects`. Granting happens
in the browser, never from the agent side:

1. In **Settings → Agent Access**, select **Allow file access until revoked**
   for the relevant project.
2. The bridge can now read the project's files. This grant alone does not
   authorize automatic edits.
3. Revoke a single grant in the same list, or use **Revoke** on Agent Access
   to clear the pairing and its file grants together. Closing the tab
   preserves both across restarts.

Without a grant, file requests return `consent_required`.

Approving `open_project` also grants that project's file access, so no second
"Allow file access" click is needed. Its dialog can enable Auto and background
access together; these choices remain limited to the approved project.

For exactness: behind the grant, the **browser responder** answers every
*read-only* registry op over the control mailbox — `search_project`,
`list_files`, `read_file`, `list_bibliography`, plus `read_document` (mapped to
the granted project's **main file**) and `compile` (always refused: no compiler
exists on this surface — it fails closed with a generic error). The kernel only
*routes* the first four to it as MCP tools; the other two are reachable only by
a client speaking the mailbox protocol directly, carry the same consent gate,
and expose nothing beyond what the grant already covers. Mutating ops
(`propose_edit`) are refused outright on this surface.

---

## Troubleshooting

**`binary_protocol_unsupported` / a binary upload cannot complete**
The web app, sync relay, and local kernel must support the same blob protocol.
Update the deployed web app and relay, then reload Accapo. The kernel checks the
signed `expect_blob` response for `protocol: "galley-blob-v1"` before sending bytes;
an older browser fails immediately with an update instruction. If a compatible
browser reserves capacity but transfer completion still fails, check that the
relay routes the `galley-blob-v1` WebSocket subprotocol. Failed uploads release
their reservations and publish no partial proposal.

**`project_not_ready`, `file_not_found` or `relay_unreachable`** (per-project mode)

Tool discovery works while the document replicates, and stderr shows the same
reason. `project_not_ready` means the room is still syncing or empty: check that
the project is shared and that the room ID matches the Share link, keep Accapo
open and retry. `file_not_found` means the project is there without a file at the
`--file` path: restart the bridge with the right path. `relay_unreachable` means
nothing answers at `--sync`.

**`no responder answered '<op>' within …ms`** (control mode)
No Agent Access responder is listening on that control room. Open Accapo in the
browser and make sure **Settings → Agent Access** is **Enabled** for the tab
holding the control room you paired with. If you revoked and re-enabled, the
room id changed — re-copy the pairing command and restart the kernel.

**`the responder refused this request`** (control mode)
The browser declined the request — e.g. you rejected the `open_project`
confirmation, or asked for a project that isn't in the library. The kernel
deliberately reports every refusal with this one generic line (responder text is
never relayed to the MCP client); the browser side shows the specifics. Re-run
with a valid `project` from `list_projects`, and approve the confirmation.

**The kernel times out even though Accapo is open and enabled** (control mode)
Responses without a valid `--response-key` signature are ignored. If you clicked
Revoke and re-enabled Agent Access, the room **and the key** changed — re-copy
the full pairing command and restart the kernel with it.

**`… the browser has not granted file access for project …`** (control mode)
The agent called `search_project`/`list_files`/`read_file` for a project you
haven't granted. In Accapo, open **Settings → Agent Access** and click
**Allow file access until revoked** next to that project, then retry.
File grants persist across restarts.

**Connection refused / the kernel exits at startup with a flag error**
The kernel **fails loud** on bad config — the error names the exact flag. A
connection that can't reach the relay usually means the **sync relay isn't
running** or the **`--sync` URL is wrong** (wrong host, wrong port, or `ws://`
vs `wss://` mismatch with an HTTPS page). Confirm the relay is up
(`pnpm --filter @galley/sync start`, listening on `:1234`) and that `--sync`
matches the relay your browser uses.

**`--compile-url must be a loopback URL …`**
The compile service URL must point at `localhost`, `127.0.0.0/8`, or `::1`, with
no embedded credentials. The kernel POSTs the document there on every `compile`,
so a non-loopback host is refused to prevent exfiltration. Start a local compile
service (`pnpm --filter @galley/compile start`, default `:3001`) and use
`http://localhost:3001`.

---

## Examples (copy-paste)

**Per-project, no compile:**

```bash
pnpm --filter @galley/mcp start -- \
  --sync ws://localhost:1234 \
  --room share-1b2c3d4e-... \
  --file /main.typ
```

**Per-project, with compile diagnostics:**

```bash
pnpm --filter @galley/mcp start -- \
  --sync ws://localhost:1234 \
  --room share-1b2c3d4e-... \
  --file /main.typ \
  --compile-url http://localhost:3001
```

**Resume a paired browser on the local development relay:**

```bash
galley-mcp --sync ws://localhost:1234
```

**Deployed HTTPS instance (secure relay):**

```bash
pnpm --filter @galley/mcp start -- \
  --sync wss://galley.example:1234 \
  --room share-... \
  --file /main.typ
```

---

## See also

- [`decisions/ADR-0020-mcp-local-kernel.md`](decisions/ADR-0020-mcp-local-kernel.md) — the local kernel design.
- [`decisions/ADR-0021-mcp-library-ops.md`](decisions/ADR-0021-mcp-library-ops.md) — the Agent Access control room.
- [`decisions/ADR-0023-mcp-auto-accept-provenance.md`](decisions/ADR-0023-mcp-auto-accept-provenance.md) — authenticated proposal provenance + opt-in auto-accept.
- [`server-and-collaboration.md`](server-and-collaboration.md) — the sync relay, rooms, and presence the kernel rides on.
- [`server-side-compile.md`](server-side-compile.md) — the opt-in compile service `--compile-url` points at.
- [`editing-and-diff.md`](editing-and-diff.md) — the search/replace + Accept-gate contract `propose_changes` uses.
- [`security-model.md`](security-model.md) — trust boundaries and per-surface posture, including the MCP surfaces.
