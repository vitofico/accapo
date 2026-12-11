# Storage schema-migration seam

Galley is local-first: the project **registry** (`galley-registry-v1`) and named
**versions** (`galley-versions-v1`) live in the browser's IndexedDB, behind the
hand-rolled `KeyValueBackend` seam (`apps/web/src/idb-project-store.ts`,
`idb-version-store.ts`). Those rows are written by whatever app build the user
last ran, and the app updates independently of stored data — a newer build can
load _older_ rows. Stored records therefore carry a versioning + migration
story, so a record-shape change can never strand or mis-read user data.

## How records are versioned

Each stored row carries an internal `schemaVersion: number` stamp. The current
project-registry shape is **version 1** (`CURRENT_PROJECT_SCHEMA_VERSION`).

- The stamp lives **only on the persisted row**. The read path strips it before
  returning, so the public `Project` type and every caller/test see the exact
  same shape as before (no `schemaVersion` leaks out).
- A row written before this seam existed has no stamp. A missing/undefined
  `schemaVersion` is treated as the **legacy baseline, version 0**, and migrates
  forward from there.

## The migration runner (`apps/web/src/storage-migrations.ts`)

Pure, dependency-free, exhaustively unit-tested (`storage-migrations.test.ts`).

```ts
type Migration = { from: number; to: number; migrate: (record: any) => any };

// Ordered, forward-only registry. v0 -> v1 = stamp the legacy row to v1.
const PROJECT_MIGRATIONS: readonly Migration[] = [
  { from: 0, to: 1, migrate: (record) => ({ ...record }) },
];

migrateRecord(record): { record, changed, unsupported }
```

`migrateRecord` reads the row's version, walks `PROJECT_MIGRATIONS` in order up
to `CURRENT_PROJECT_SCHEMA_VERSION`, stamps the result, and reports whether it
changed.

### Fail-safe contract

| Case                                                       | Behavior                                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Row already at current version                             | identity — `changed:false`, no rewrite                                                                            |
| Row at legacy baseline (no stamp / v0)                     | migrate forward, `changed:true`, stamp current version                                                            |
| Row **newer** than this build (future version)             | returned **untouched**, `unsupported:true` — never silently downgraded or corrupted; the store skips rewriting it |
| **Gap** in the chain (no step starts at the row's version) | **throws** a clear error rather than guessing                                                                     |

Migrations must be **pure** and must **not mutate** their input (return a new
object); the runner stamps `schemaVersion` for you, so a step need not set it.

## How it is wired into the read path

The project store migrates **lazily, on read** (`IdbProjectStore.readProject`):

1. fetch the stored row;
2. `migrateRecord` it forward to the current version;
3. if `changed`, **persist the migrated row back** (`put`) so each row is
   migrated at most once and the migration is durable;
4. strip `schemaVersion` and return the public `Project`.

Writes (`createProject`, `updateProject`) stamp the current version on the
stored row, so freshly-written rows are already current and read back as
`changed:false` (no rewrite). A fresh app boot is byte-for-byte unchanged.

## Adding a future migration

When the registry row shape changes, the seam makes the change safe in **two
one-line edits**:

1. append a step to `PROJECT_MIGRATIONS`, e.g.
   `{ from: 1, to: 2, migrate: (r) => ({ ...r, newField: defaultValue }) }`;
2. bump `CURRENT_PROJECT_SCHEMA_VERSION` to `2`.

The runner composes the steps in order, so a legacy (v0) row jumps straight
through `v0 -> v1 -> v2` on its next read, and a v1 row picks up only `v1 -> v2`.

## Scope

- **Project registry** (`idb-project-store.ts`) is wired through the runner.
- **Version store** (`idb-version-store.ts`) shares the same `KeyValueBackend`
  seam and `runMigrations` is generic enough to serve it (pass its own registry
  - target), but it is **not yet routed** through the runner: its rows have
    never changed shape, so there is no migration to run. When the `Version` or
    tree-row shape first changes, add a `VERSION_MIGRATIONS` registry and route
    `listVersions`/`getVersionTree` through `runMigrations` the same way.
- The per-project `y-indexeddb` doc dbs are owned by Yjs's own upgrade path and
  are out of scope for this record-level seam.

## Transaction and index upgrade (IndexedDB schema 2)

The database names and record IDs stay unchanged. Schema 2 adds membership
indexes (`userProject`, `projectId`), the project owner index, version indexes
(`projectSeq`, `seq`), and a `counters` store. It neither deletes nor rewrites
existing records. IndexedDB backfills indexes during its atomic upgrade. The
first version save initializes the durable sequence counter from the indexed
maximum; later saves allocate and persist it alongside the tree and metadata
in one transaction. Duplicate version IDs fail rather than overwrite history.

Project creation and owner membership commit together. Patches, lazy migration,
and project deletion run in read-write transactions, so independent metadata
edits from other tabs survive. Same-field writes use transaction order (last
committed patch wins). Request success is provisional: operations acknowledge
only transaction completion and reject on abort. Transaction callbacks may
only await their scoped database operations, never network or timer work.

Future-format projects remain readable and exportable. Rename, archive,
member changes and deletion throw `UnsupportedProjectSchemaError` with an
update-app explanation, preserving unknown fields and stored bytes.

`listProjectsForUserPage` uses a project-ID cursor. `listVersionPage` uses a
sequence-and-ID cursor, including deterministic pagination of legacy rows with
tied sequence values. Limits are 1–500 (default 50); each page reads at most its
limit plus one matching index row. The History panel requests 50 newest local
versions and offers “Load older versions”. Connector history still requires a
complete local/remote merge while connected. The library retains its complete
list for global name/tag/search/sort behavior, but membership access is indexed
and read in bounded chunks.

Rollback preserves data: newer builds can reopen schema 2 with unchanged row
shapes. An old build that explicitly opens schema 1 cannot open a schema-2
database (`VersionError`); do not delete browser databases to downgrade. Deploy
a compatible build that opens schema 2 instead. Connections close on
`versionchange` so future additive upgrades can proceed.

## Explicit removal and recoverable trash

The library's Delete action first moves an active project to recoverable trash
(the existing archive flag). Show archived projects and Unarchive to restore
its document, assets and saved history. Retention is indefinite: there is no
automatic purge. Permanent deletion is offered for archived projects and names
the scope: this browser's document, assets and named history, plus an optional
server-copy removal and share revocation. A failed server step preserves the
local entry. Local cleanup records an in-progress journal; a blocked draft
connection reports that other tabs must close and keeps the registry entry for
an explicit retry. Successful retries are idempotent. Local-only deletion
intentionally leaves any server copy available to restore.

Library backups run with at most two concurrent projects and a per-project
30-second deadline. Hydration, network calls and asset transfer are cancellable;
leaving the library or deleting/keeping a project local cancels its pending
work. Successful server confirmation records the acknowledged Yjs revision and
time in device storage. Failed or cancelled work stays unconfirmed. A stale
server list cannot reinsert deleted projects or queue their upload.

Library organization supports explicit checkbox selections, combined search/tag/
archive filters, device-persisted named views, and scoped bulk tagging, trash or
restore. Trash requires a count-and-name selection confirmation. Every bulk
operation reports progress and per-project failures; successful rows are not
rolled back because another selected project failed.
