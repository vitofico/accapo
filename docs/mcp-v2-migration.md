# Migrating Accapo MCP clients to v2

Upgrade the bridge or hosted server and its client instructions together. Restart
the MCP connection, refresh tool discovery and update any allowlists, prompts
or response parsers. Version 2 removes the old names without aliases. Existing
projects, grants, review settings and browser control messages are unchanged.
If a rollout needs to be reversed, restore the previous server and client
instructions together.

## Discovery

Use MCP `tools/list` for the precise input schema, then `get_capabilities` for
`data.contractVersion` (2), mode, routes, limits and enabled tool names.
`list_projects` also includes `data.capabilities`. Use the returned `projectId`
as `project`. A direct room identifies its only project as `current`.

| Connection | Advertised tools | Availability |
| --- | ---: | --- |
| Unconfigured | 1 | Only `get_capabilities` |
| Local room | 13 or 15 | A compiler enables `compile` and `preview_changes` |
| Paired local bridge | 21 | Browser grants, open project and byte channel checked per call |
| Hosted HTTP | 13–19 | Compiler adds two tools, retained history adds two, PDF export and authorized project creation each add one |

Discovery stays stable when a project opens. Visibility does not grant access.
Hosted history and PDF delivery require an authorization recheck. The paired
bridge can read a granted project through its browser before opening it.
If the browser can only send a numbered preview, `read_file` returns
`browser_update_required`. Update Accapo or use `open_project` to read exact source. Opening a different project requires a new bridge session.

## Tool mapping

| Previous tool | v2 tool | Client change |
| --- | --- | --- |
| `galley_ping` | `get_capabilities` | Check `ok`, version and optional echo. No `pong` field. |
| `list_projects` | `list_projects` | Read `data.projects` and `data.capabilities`. |
| — | `get_project` | Read the live entrypoint, review mode and effective limits without loading source. A browser-managed verdict depends on the browser's settings. |
| `list_files` | `list_files` | Use `data.files` and the live `data.mainFile` when available. |
| `read_file` | `read_file` | Read `data.text` verbatim or inspect the binary pointer in `data`. |
| `search_project` | `search_project` | Look for hits under `data.files`. A browser-only search returns `data.text`. |
| `project_context` | `get_context` | Keep `query` and optional `budget` and `cursor`. |
| `semantic_search` | `semantic_search` | Check window coverage before claiming completeness. |
| `list_bibliography` | `list_bibliography` | Read the entries or browser summary in `data`. |
| `check_document` | `check_document` | Check `data.incomplete` and `meta.truncated`. |
| `compile` | `compile` | Inspect `data.ok` for the live build. |
| `preview_changes` | `preview_changes` | Inspect `data.ok` and keep `data.previewId` for the same draft. |
| `propose_edit` | `propose_changes` | Move `path` and `edits` into one edit operation. |
| `propose_files` | `propose_changes` | Keep `ops`. Use `mailbox: "files"` for file-set review of a lone edit. |
| `proposal_status` | `get_proposal` | Supply `project` and `proposalId`. |
| `import_files` | `import_files` | Always awaits human review. Read top-level conversion warnings. |
| `list_versions` | `list_versions` | Use the opaque IDs from this connection. Browser saves and hosted checkpoints differ. |
| `list_version_files` | `get_version` | Supply `project`, `versionId` and optional `cursor`. |
| `read_version_file` | `get_version` | Supply `path` instead of `cursor`. Read `data.text`. |
| `request_restore_version` | `request_restore` | Paired only. Restore requires review. |
| `export_compiled` | `export_document` | Pass `project`. Paired defaults to `artifact`, hosted to `embedded`. |
| `save_artifact` | `export_document` | Paired only. Pass `project`, `delivery: "save"`, retained `hash` and an absolute path to a new `.pdf` file in `destPath`. |
| `create_project` | `create_project` | Paired clients open the new ID. Hosted clients with `projectCreation: "auto"` use it directly and can retry with `resumeProjectId`. |
| `open_project` | `open_project` | Paired only. Check `data.status` and consent outcome. |

## Submitting edits

For example, submit this input to `propose_changes` in a room.

```json
{
  "project": "current",
  "request": "Correct the title",
  "ops": [
    {"kind": "edit", "path": "/main.typ", "edits": [{"search": "= Draft", "replace": "= Report"}]}
  ]
}
```

A lone edit defaults to single-file review. Other batches use atomic file-set
review. Only upload-capable bridges advertise `create-binary` and
`create-binary-path`. A successful preview lets you pass its `previewId` with
the same operations to detect stale edits. It grants no permissions.
Ask and Auto retain their project-specific consent rules. Follow a pending
proposal with `get_proposal`. Check the verdict even if the request succeeded.

## Reading responses

Parse the first MCP text block once. For example, a successful text read returns

```json
{
  "ok": true,
  "data": {"text": "= Draft"},
  "meta": {"contractVersion": 2, "truncated": false, "nextCursor": null},
  "warnings": []
}
```

- A handled failure sets MCP `isError`, returns `ok: false`, and adds
  `error.code`, `error.message`, `error.retryable` and `error.recovery`.
  SDK schema failures, unknown tools, transport failures and authentication
  errors can occur before a handler runs. Handle ordinary MCP or HTTP errors
  before assuming an envelope.
- A completed build can return `ok: true` with `data.ok: false` and diagnostics.
  A completed proposal lookup can report `rejected` or `unknown`.
- On `consent_required`, request a grant. On `no_project_attached`, use
  `open_project`. On `stale_preview`, refresh and preview again. On
  `unconfirmed`, check the proposal ID or inspect the document and History
  before considering resubmission. Never retry writes blindly.
- Pass a non-null `meta.nextCursor` unchanged as `cursor` with the same arguments.
  A truncated response may have no continuation. Inspect tool-specific
  coverage fields and narrow the request as needed.
- Hosted PDF exports include an additional embedded resource block. Paired
  artifacts are temporary and can be saved once. Existing files are protected
  from overwrite. Never send local paths to hosted export.

See the [workflow guide](mcp.md) and [local setup](mcp-kernel-setup.md) for
limits and approval details.
