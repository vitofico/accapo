# Draft durability and complete recovery

The browser draft adapter uses the existing **y-indexeddb version 1 database
format**: `updates` contains auto-incremented standard Yjs updates and `custom`
is preserved. Existing drafts need no migration and remain readable by
`IndexeddbPersistence`. The adapter owns transactions directly because the
upstream provider does not expose commit acknowledgement or asynchronous errors.

`DraftStore.whenSynced` means successful hydration, not a save acknowledgement.
The browser adapter additionally exposes `getState`, `subscribe`, `flush`, and
`retry`. State contains an observed revision and a committed revision; only a
completed IndexedDB write transaction advances the latter. `flush()` captures
the current revision and waits for its commit. Import creation awaits that
barrier after text and binary pointers are written, before exposing a registry
row. Failed writes retain their updates; Retry stores the whole current state.
A failed initial load requires export and reload, rather than merging a
speculative fallback seed into previously unread history.

Hydration validates all stored updates in a temporary Y.Doc before merging into
live state. A failed load can leave the editor usable in memory but never
qualifies its fallback state for destructive blob cleanup. Compaction reads and
merges the full stored log in the same transaction that replaces it, preserving
updates written by another tab. This does not add live cross-tab transport.

The save chip reports local commit health independently of the relay's durable
snapshot confirmation. A healthy local cache may show Offline. A failed cache
with a current confirmed server revision shows Saved on server. A failed cache
without that confirmation shows Not saved and offers export/retry. The server
confirmation is invalidated on document updates and connection loss. Neither
navigator.onLine nor a sync handshake counts as durable server confirmation.

## Versions and archives

New local named versions contain an editable text tree plus
`.galley/version.json`, an internal `accapo.version/v1` envelope with immutable
binary hash references and author identity. Source and Git materialization do
not create this envelope. Saving a complete version requires its live assets to
be locally available and hash-valid. Old text-only versions remain readable.
Restoring figures and the main/file tree uses human CRDT edits. Agent
instructions and workbench settings restore only when explicitly selected.
Every restore first commits a complete `Before restore` version locally; Undo
restore remains available after History closes. A concurrent document change
while restore loads/checkpoints cancels the apply.

Source recovery exports include `.galley/backup.json`, a hash/size manifest of
all archive entries and an explicit missing-file list for partial copies. The
app preflights missing assets before download and offers retry, cancellation or
an explicitly partial copy. Git exports use the same preflight but retain their
standard bare-repository format. Verify recovery copy reconstructs a scratch
input from the archive and compiles it in a separate local worker; compiler
errors are distinguished from byte-integrity failures.

Backup with named history is opt-in. `.galley/history.json` carries ordered local
milestones, labels, messages, contributors, timestamps and complete-version
authors. Historical assets are content-addressed, deduplicated against live
entries, and transferred once. Native import validates manifest and history
before review; Accept stores the history before exposing the new project.
Historic-only pointers are immediately tombstoned to protect their bytes from
orphan GC. Imported versions receive new IDs while retaining order and dates.
Hosted checkpoints are not copied into these local-history archives.

Native archive entry/count/size limits apply to generated recovery archives as
well as imports. A complete checkpoint is not a frozen compiler, package
registry or external font environment: identical source/assets can compile
differently after those dependencies change. Recovery verification reports the
current local compiler result; it is not a promise of future byte-identical PDFs.

Native recovery imports also preserve the exact `/.galley/instructions` text.
The review screen displays those instructions and states that Accept imports
them into the new project. Only that exact config path and validated workbench
records bypass the ordinary reserved-path gate; neither can become the main
entrypoint. Verification reconstructs the same instruction file in scratch input.

Device/account export merges committed drafts with frozen cached live sessions
retained across routing, including pending and failed post-hydration writes.
Live revision checks run after preparation and before the final aggregate
receipt; a changed project is excluded from successful entries and must retry.
The operation uses scratch state and leaves retained sessions intact. Initial
hydration failure or missing assets cannot claim a complete device backup. The
checklist requires a human to confirm the downloaded copy and invalidates that
confirmation on subsequent cached-draft changes. Unsaved work in other browser
tabs is explicitly outside this tab's runtime inventory and needs its own export.

Named-history export refuses unavailable historical bytes rather than offering
an archive that cannot reconstruct those milestones. The writer can retry asset
recovery or choose a live-only Source bundle instead.

`CollabProject.revision()` is now a local update epoch, shared by wrappers over
the same Y.Doc. It is an O(1) cache/restore guard token, includes deletion-only
updates, and is not suitable as a wire state vector or content fingerprint.
