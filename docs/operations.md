# Installation checks, recovery and release evidence

The default local workspace needs no backend. Connected features require a coherent
installation; a configured URL alone is not proof of persistence or recoverability.

## Check a connected installation

Set `GALLEY_METRICS_TOKEN` from the same operator secret in web, sync and connector.
The secret enables `GET /metrics` and `GET /internal/installation`; callers present
`Authorization: Bearer …`. Unauthenticated requests receive 404. Keep these endpoints
inside the operator network. They return aggregate counts, durations and capability
booleans, never document text, request paths, tokens, project IDs or room IDs.

Initialize the shared data volume once, before mounting it into all three services:

```sh
node scripts/installation-doctor.mjs init-data /srv/galley/data
```

This creates a random marker without overwriting an existing one. Services expose
only its SHA-256 fingerprint. The doctor checks that the services see the same marker;
this is evidence of a shared mount, not proof of filesystem coherence under load.
Configure explicit operator-reachable URLs in `installation.json`:

```json
{
  "services": {
    "web": "https://workspace.example",
    "sync": "http://relay.internal:1234",
    "connector": "http://connector.internal:8790"
  },
  "require": { "serverCopy": true, "hostedConnector": true, "auto": true }
}
```

```sh
node scripts/installation-doctor.mjs check installation.json
```

A failed check exits nonzero and identifies a fixed check code. Read the first
failure of a service: the later ones often follow from it. `<service>.reachable`
fails when no HTTP answer arrives within three seconds, or the address redirects.
`<service>.endpoint` fails when an answer arrives that is not the expected JSON,
which usually means a wrong or unset `GALLEY_METRICS_TOKEN` on one side. `require`
accepts only `serverCopy`, `hostedConnector` and `auto`, each `true` or `false`.
Prefixes such as
`/sync` are retained. The doctor does not create projects, issue grants or mutate
live documents. Complete the end-to-end close-all-tabs/reconnect test before
promising hosted durability. Static builds can declare
`VITE_GALLEY_CONNECTED_SERVICES=none`; sharing then explains the missing relay
without attempting a derived socket. An explicitly configured relay still works.

## Readiness, draining and metrics

`/readyz` checks enabled storage dependencies, while `/healthz` (or `/` on sync)
keeps its existing process/SPA check. Storage probes are cached for two seconds,
coalesced and bounded to one second; writable stores receive a tiny temporary,
fsync-backed write which is removed immediately. Missing mounts are never recreated
by polling. Connector readiness also checks the configured relay and optional compile
service. An optional service that is not configured cannot block readiness.

Metrics are cumulative since process start. Web and connector report aggregate active,
completed, failed/refused counts and total/max duration. Relay reports active room and
connection counts, pending persistence writes, write duration, persistence/load/
compaction failures and storage totals. It also counts the connections it refused or
cut, by reason: `closedAuth`, `closedOrigin`, `closedRooms` (room table full),
`closedRate`, `closedAwareness` (presence limits), `closedSlowPeer` (could not keep
up), `closedUnresponsive` (stopped answering) and `closedRetired`. If these stay flat
while people report disconnects, look at the network or proxy. Compile reports its own fixed latency buckets
and admission counters. A zero storage total can mean accounting is disabled; it does
not establish that a deployment stores no documents. No per-document lag estimate is
claimed. Poll readiness separately from capacity and storage-failure counters.

Compile and connector reject new work after shutdown begins and drain accepted HTTP
requests. Repeated signals cannot bypass that drain. The default compile deadline is
at least 30 seconds or its configured worker timeout plus five seconds; connector gets
95 seconds. Forced expiry exits nonzero. Kubernetes grace periods and Compose stop
deadlines exceed the application deadlines; increase both when increasing compile
budgets. The model proxy gives running answers 60 seconds to finish. A request interrupted by a hard deadline remains an uncertain outcome: read
the project/proposal/checkpoint status before retrying an applying operation.

## Take and rehearse an offline backup

Stop **every writer** first: web, relay, connector, maintenance jobs and every replica.
Do not use these commands against a live deployment. Prepare an absolute-path config:

```json
{
  "stores": {
    "data": "/srv/galley/data",
    "crdt": "/srv/galley/crdt",
    "connector": "/srv/galley/connector",
    "sessions": "/srv/galley/sessions"
  }
}
```

`data` and `crdt` are required; omit connector/sessions if unused. The tool refuses
links, overlapping roots, existing destinations and changes detected during copying.
Stopping writers is the consistency mechanism; hash comparison cannot replace it.
Protect and encrypt backup storage separately: backups contain plaintext documents
and account data. The tool restricts created directories/files to owner access.

```sh
node scripts/server-backup.mjs create stores.json /backup/new-snapshot --writers-stopped
node scripts/server-backup.mjs verify /backup/new-snapshot
node scripts/server-backup.mjs restore /backup/new-snapshot /rehearsal/new-root --writers-stopped
```

The manifest records store roles, relative file names, byte lengths and SHA-256 hashes.
Restore copies verified bytes into a new root, rechecks them and quarantines each
store. Services refuse to start on quarantined stores. Point the rehearsal at a
separate identity/provider and keep the original installation offline.

Before activation, the operator must reconcile account closures, permanent project
deletions and access revocations newer than the backup against the authoritative
lifecycle record; apply those records and purge affected restored content. Rotate
session/connector credentials so a restored credential cannot revive revoked access.
The backup tool cannot reconstruct records absent from the backup or authenticate an
external lifecycle ledger. If that evidence is unavailable, keep the restored stores
isolated and recover individual authorized documents instead of reopening access.

After completing that reconciliation, record an operator report with the exact
`createdAt` from `manifest.json`:

```json
{
  "format": 1,
  "backupCreatedAt": "2026-12-11T00:00:00.000Z",
  "lifecycleReconciled": true,
  "credentialsRotated": true
}
```

```sh
node scripts/server-backup.mjs activate /rehearsal/new-root reconciliation.json --writers-stopped
```

Activation verifies the report matches the quarantined snapshot, records it and
removes the quarantine markers. The attestation is atomically published and fsynced
before removing any marker. Rerunning activation with the same report resumes a
partial marker removal and succeeds again after completion; a conflicting report
is refused. It records an operator attestation, **not an automatic
proof** that reconciliation is correct. Configure the restored roles as service
volumes, run the doctor, then verify text, assets, checkpoint history and a fresh
sign-in. Record elapsed backup/restore/reconciliation time and last acknowledged
write; recovery-time and recovery-point objectives require deployment measurements.

## Candidate image and resumable releases

The release workflow builds a local production-only runtime candidate, starts every
service on an isolated Docker network and runs a real browser against that image.
The browser checks bundled WASM/fonts, asset rendering, reload persistence and PDF
bytes. It shares the web container's network namespace so localhost remains a secure
browser context. No host ports are published.

```sh
docker build --target runtime -t galley-candidate .
docker build --target test -t galley-browser-runner .
scripts/check-runtime-image galley-candidate galley-browser-runner
```

Only after smoke succeeds does the workflow reserve a source version tag, publish the
candidate and immutable version reference, attach `release-manifest.json`, then move
`stable` to that tested digest. A retry reuses the commit-labelled candidate/version;
conflicting source/image versions fail. Old workflow retries cannot move `stable`
back over a newer source revision. A source tag may temporarily exist without a
published image after an interrupted push; rerun that commit's workflow to finish it.
No deployment is automatic. Production promotion and rollback remain operator actions.

Pinned Chromium remains the full browser gate. Firefox/WebKit additionally cover
native asset persistence, proposal review, server-copy recovery and real export
workflows. The separate scheduled current-Chromium job is diagnostic and leaves the
pinned baseline intact. Treat downloaded bytes and browser console errors as separate
signals; a benign console change cannot prove a corrupt export is safe.

## Room ownership and capacity

Keep **one active relay owner per room**. The Kubernetes deployment uses
one replica and Recreate. Never let a rolling replacement and its predecessor
write the same room log at once. Stop admission, finish accepted writes,
flush and stop the old owner, then start the successor against the same
durable store. Clients reconnect and exchange missing updates.

Run the contention and handoff rehearsal on a representative volume with
`BENCH=1 pnpm exec vitest run --reporter=verbose --silent=false apps/sync/src/sync-server-persistence.test.ts -t 'single-owner room handoff'`.
The small case also runs during routine verification. It checks every
writer against a fresh reconstruction of the append log, replaces the
owner, joins a new reader and verifies a subsequent edit on every writer.

In a local run during concurrent builds, 2, 8 and 24 writers producing 12
edits each took about 1.49, 3.72 and 14.39 seconds respectively to converge
and persist. Replacement through first recovered read took 184, 140 and
704 milliseconds. These are single-run development observations. They
are unsuitable for sizing a production service. An earlier 24-writer run
exceeded a ten-second observation window. Measure on the target volume
before setting an admission limit.

Before scaling across machines, introduce a durable room ownership record
with a monotonically increasing generation. Every append, compaction,
retirement and confirmation must reject stale generations at the storage
boundary. Route every connection for a room to its holder, drain and flush
before relinquishing it, then have the new holder restore through the last
confirmed revision. Test owner loss during the transfer, delayed writes from
the former owner, network partitions and eventual convergence before
enabling multiple replicas. This deployment has no distributed fencing.

## Release verification and source labels

Set `ACCAPO_SOURCE_URL` to the public repository root and `ACCAPO_REVISION` to the
40-character build commit before building the web app. Both are Docker runtime
build arguments too. The notices page links the corresponding source tree and
loads its attribution texts locally. A build without revision metadata marks
the revision unknown. See the [font inventory](../apps/web/scripts/font-inventory.json)
for upstream URLs and original and distributed hashes. New Computer Modern
uses the embedded GUST statements of the specific staged font files.

The candidate check parses a newly downloaded two-page PDF. The separate
upgrade test opens the last stable bundle, writes an illustrated two-file
project with a named version and then serves the new bundle at the same origin.
Run `node apps/web/scripts/upgrade-dist.mjs PREVIOUS_DIST CANDIDATE_DIST` locally.
For the public demo run `node apps/web/scripts/pages-smoke.mjs PAGES_DIST`
after preparing its subpath build and fallback document.

The release inventory covers the tested runtime image. Match the SHA-256 of
`runtime.cdx.json` against `inventory.sha256` in the release manifest and
compare its `accapo.runtime` property with the manifest image reference.
With both files in the current directory, run
`node scripts/runtime-inventory.mjs verify release-manifest.json` offline.
Entries of type `file` under `apps/web/dist/` identify bundled browser assets
by their own SHA-256, separately from installed package metadata.
The source inventory stays separate. If a registry lookup fails, retry after
resolving it. An ambiguous reference, a label conflict or a different digest
requires reconciliation. Automatic Pages deployment checks the actual promoted
revision and digest again before publishing. A deliberate manual deployment
remains available to operators.
