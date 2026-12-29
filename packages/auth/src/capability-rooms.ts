/**
 * Capability-room registration/revocation POLICY (#1 slice 2) — the
 * framework-agnostic core behind `POST /auth/capability-rooms` and
 * `POST /auth/capability-rooms/:roomId/revoke` (the Hono wiring lives in
 * `apps/web-server/src/auth-router.ts`, like the rest of the OIDC router).
 *
 * Inputs arrive PRE-AUTHENTICATED: the router has already resolved a valid
 * session (userId + its expiry) and enforced the same-origin check; this module
 * owns everything else — body validation, the reserved-namespace gate,
 * idempotency, tombstoned revocation (no resurrection within the 512-deep
 * per-user retention window — see TOMBSTONE_CAP_PER_USER), per-user caps, and
 * the registration-time GC of expired control records.
 *
 * CONCURRENCY (security-round HIGH-2/M4): the cap check is read-count-then-write
 * against shared registry state, so registration is SERIALIZED PER USER with an
 * in-process keyed mutex — concurrent POSTs for distinct roomIds by one user
 * cannot all pass the cap. Every registry WRITE (register put, revoke put, GC
 * remove) additionally holds that ROOM's lock, and GC re-reads each candidate
 * under it before removing — a concurrently re-registered (now ACTIVE) record
 * can never be swept. In-process locking suffices because exactly ONE
 * web-server process mounts these routes and owns registry writes (the sync
 * relay only READS); a multi-writer web deployment would need file locks.
 *
 * Error DISCIPLINE: every failure is a constant `{ ok: false, code }` shape —
 * no roomIds, userIds, paths, or store internals are ever echoed, and revoke
 * answers identically for "no such room" and "not yours" (no ownership oracle).
 */
import {
  CONNECTOR_REVIEW_MODES,
  isActiveCapabilityRoom,
  isCapabilityRoomId,
  isProjectReplicaKind,
  type CapabilityRoomKind,
  type CapabilityRoomRecord,
  type CapabilityRoomStore,
  type ConnectorReviewMode,
  type ProjectShareState,
} from "@galley/shared";
import { randomToken } from "./oidc-core.js";

/** Max ACTIVE capability rooms (share + control) one user may hold. */
export const MAX_ACTIVE_CAPABILITY_ROOMS_PER_USER = 128;
/** Max ACTIVE control rooms one user may hold (a user runs few agent sessions). */
export const MAX_ACTIVE_CONTROL_ROOMS_PER_USER = 8;
/** Max projects one user may keep connected to the hosted connector (ADR-0033). */
export const MAX_ACTIVE_CONNECTOR_ROOMS_PER_USER = 32;
/**
 * Max server copies one user may keep (ADR-0035). Every project has one by
 * default, so they are counted apart from the share/control rooms above: a
 * person with many projects must still be able to share one.
 */
export const MAX_ACTIVE_COPY_ROOMS_PER_USER = 1024;
/**
 * Max revocation TOMBSTONES retained per user, FIFO-pruned on revoke
 * (verification round, M: unbounded permanent tombstones). Tombstones must
 * persist (they are the no-resurrection guarantee) but cannot be allowed to
 * grow without bound: an authenticated register→revoke loop with fresh ids
 * would otherwise mint unlimited tiny files on the shared data volume — a
 * disk-exhaustion vector limited only by request rate. The trade-off of
 * pruning the OLDEST beyond 512: resurrection re-opens ONLY for that exact
 * pruned id, ONLY via an authenticated user deliberately re-registering it —
 * the most recent 512 revocations stay absolutely protected, and disk is
 * bounded at ~512 tiny JSON files per user.
 */
export const TOMBSTONE_CAP_PER_USER = 512;
const ORPHAN_VIEWER_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * Per-key in-process serialization (a local copy of the persistence
 * `KeyedMutex` — `@galley/auth` cannot depend on `@galley/persistence`).
 * `run` chains ops per key so each runs to completion before the next starts.
 */
class KeyedMutex {
  private readonly chains = new Map<string, Promise<unknown>>();

  run<T>(key: string, op: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(op, op); // run regardless of the previous op's outcome
    // Install a never-rejecting tail so a failed op can't poison the chain.
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(key, tail);
    // Drop the entry once this tail settles AND it's still the installed one, so
    // the map doesn't grow unbounded across many distinct keys.
    void tail.then(() => {
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return next;
  }
}

/**
 * One mutex per registry store (WeakMap so a dropped store frees its locks).
 * Keys are namespaced (`user:` / `room:`) and the ONLY nesting order is
 * user → room (register holds its user lock while taking room locks; nothing
 * ever takes a user lock while holding a room lock), so no deadlock is possible.
 */
const storeLocks = new WeakMap<CapabilityRoomStore, KeyedMutex>();
function locksFor(store: CapabilityRoomStore): KeyedMutex {
  let locks = storeLocks.get(store);
  if (locks === undefined) {
    locks = new KeyedMutex();
    storeLocks.set(store, locks);
  }
  return locks;
}

/** The constant-shape route result the HTTP layer serializes verbatim. */
export type CapabilityRoomRouteResult =
  | { status: 200; body: { ok: true; roomId?: string; viewerRoomId?: string; roomIds?: string[] } }
  | {
      status: 400 | 401 | 403 | 404 | 409 | 410 | 413;
      body: { ok: false; code: CapabilityRoomErrorCode };
    };

export type CapabilityRoomErrorCode =
  | "invalid" // malformed body / id / kind / projectId
  | "unauthenticated" // no valid session (set by the router)
  | "forbidden" // origin mismatch (router), conflict, or revoked-id resurrection
  | "unknown" // revoke: no such room OR not the creator (identical on purpose)
  | "cap-exceeded" // per-user active-room cap hit
  | "exists" // connector: this project already has an active connector room
  | "share-changed" // create was overtaken by a stop or other project change
  | "project-deleted" // this account's project identifier is permanently retired
  | "too-large"; // oversized body (set by the router)

const ok = (): CapabilityRoomRouteResult => ({
  status: 200,
  body: { ok: true },
});
const fail = (
  status: 400 | 401 | 403 | 404 | 409 | 410 | 413,
  code: CapabilityRoomErrorCode,
): CapabilityRoomRouteResult => ({ status, body: { ok: false, code } });

export interface RegisterCapabilityRoomInput {
  /** The parsed JSON request body (UNTRUSTED — validated here). */
  body: unknown;
  /** The authenticated session's userId (becomes `createdBy`). */
  userId: string;
  /** The authenticated session's absolute expiry — a control room's expiry. */
  sessionExpiresAtMs: number;
  nowMs: number;
  /**
   * Whether the operator enabled the hosted connector (ADR-0033, default off).
   * Unset → a `connector` registration is `invalid`, like any unknown kind.
   */
  allowConnector?: boolean;
  /** Trusted server input only, never parsed from the registration body. */
  createdByTokenId?: string;
  /**
   * Whether this deployment keeps server copies (ADR-0035). Unset → a `copy`
   * registration is `invalid`, like any unknown kind.
   */
  allowCopy?: boolean;
  /** Whether the web server advertises managed invitations for its relay. */
  allowHumanShare?: boolean;
}

const isReviewMode = (value: unknown): value is ConnectorReviewMode =>
  CONNECTOR_REVIEW_MODES.includes(value as ConnectorReviewMode);

/** A connected project's display name: short, one line, no control characters. */
const isProjectName = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= 120 &&
  !/[\u0000-\u001f\u007f]/.test(v);

export const isShareProjectId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 256 &&
  !/[\u0000-\u001f\u007f]/.test(value);

export interface HumanShare {
  roomId: string;
  viewerRoomId: string;
}

type ProjectShareAuthority = Required<Pick<CapabilityRoomStore,
  "readProjectShare" | "appendProjectShare" | "readProjectShareRoom" | "bindProjectShareRoom"
>>;

function projectShareAuthority(store: CapabilityRoomStore): CapabilityRoomStore & ProjectShareAuthority {
  if (
    !store.readProjectShare || !store.appendProjectShare ||
    !store.readProjectShareRoom || !store.bindProjectShareRoom
  ) throw new Error("Managed sharing is unavailable");
  return store as CapabilityRoomStore & ProjectShareAuthority;
}

async function associatedHumanShares(
  store: CapabilityRoomStore,
  userId: string,
  projectId: string,
  nowMs: number,
): Promise<HumanShare[]> {
  const records = await store.list();
  const recordsByRoom = new Map(records.map((record) => [record.roomId, record]));
  return records.flatMap((alias) => {
    if (
      alias.kind !== "share-viewer" ||
      alias.createdBy !== userId ||
      alias.projectId !== projectId ||
      !isCapabilityRoomId(alias.viewerForRoomId) ||
      !isActiveCapabilityRoom(alias, nowMs)
    ) return [];
    const parent = recordsByRoom.get(alias.viewerForRoomId);
    return isLiveViewerParent(parent, alias, nowMs)
      ? [{ roomId: parent.roomId, viewerRoomId: alias.roomId }]
      : [];
  });
}

async function activeHumanShare(
  store: CapabilityRoomStore & ProjectShareAuthority,
  state: Extract<ProjectShareState, { kind: "active" }>,
  userId: string,
  projectId: string,
  nowMs: number,
): Promise<HumanShare | null> {
  const { roomId, viewerRoomId } = state;
  const [parent, alias, writerScope, viewerScope] = await Promise.all([
    store.get(roomId),
    store.get(viewerRoomId),
    store.readProjectShareRoom(roomId),
    store.readProjectShareRoom(viewerRoomId),
  ]);
  return alias?.kind === "share-viewer" &&
    alias.createdBy === userId &&
    alias.projectId === projectId &&
    writerScope?.userId === userId && writerScope.projectId === projectId &&
    viewerScope?.userId === userId && viewerScope.projectId === projectId &&
    isActiveCapabilityRoom(alias, nowMs) &&
    isLiveViewerParent(parent, alias, nowMs)
    ? { roomId, viewerRoomId }
    : null;
}

export async function listHumanShares(
  store: CapabilityRoomStore,
  userId: string,
  projectId: string,
  nowMs: number,
): Promise<HumanShare[]> {
  const authority = projectShareAuthority(store);
  const state = await authority.readProjectShare(userId, projectId);
  if (state?.kind === "active") {
    const active = await activeHumanShare(authority, state, userId, projectId, nowMs);
    return active ? [active] : [];
  }
  if (state) return [];
  const legacy = await associatedHumanShares(store, userId, projectId, nowMs);
  const shares: HumanShare[] = [];
  for (const share of legacy) {
    // Pending registrations bind both credentials before staging room files.
    // Those files can be visible before their project revision commits. Old
    // unscoped writers also need an explicit Create to adopt their pair.
    if (
      (await authority.get(share.roomId))?.projectId === projectId &&
      !(await authority.readProjectShareRoom(share.roomId)) &&
      !(await authority.readProjectShareRoom(share.viewerRoomId))
    ) shares.push(share);
  }
  return shares;
}

interface HumanShareRegistration {
  authority: CapabilityRoomStore & ProjectShareAuthority;
  projectId: string;
  observed: ProjectShareState | null;
  nowMs: number;
}

async function bindShare(
  authority: ProjectShareAuthority,
  userId: string,
  projectId: string,
  share: HumanShare,
): Promise<boolean> {
  return (await authority.bindProjectShareRoom(share.roomId, userId, projectId)) &&
    (await authority.bindProjectShareRoom(share.viewerRoomId, userId, projectId));
}

async function publishHumanShare(
  registration: HumanShareRegistration,
  share: HumanShare,
  userId: string,
): Promise<CapabilityRoomRouteResult> {
  const { authority, projectId, nowMs, observed } = registration;
  if (await authority.appendProjectShare(userId, projectId, {
    revision: (observed?.revision ?? 0) + 1, kind: "active", ...share,
  })) return { status: 200, body: { ok: true, ...share } };

  const current = await authority.readProjectShare(userId, projectId);
  if (current?.kind === "deleted") return fail(410, "project-deleted");
  // Only the immediate competing create counts as a winner for this request.
  // A later active pair belongs to a new generation after an intervening Stop.
  if (current?.kind === "active" && current.revision === (observed?.revision ?? 0) + 1) {
    const active = await activeHumanShare(authority, current, userId, projectId, nowMs);
    if (active) {
      await authority.appendProjectShare(userId, projectId, current);
      return { status: 200, body: { ok: true, ...active } };
    }
  }
  return fail(409, "share-changed");
}

async function putHumanShare(
  registration: HumanShareRegistration,
  record: CapabilityRoomRecord,
  registerParent: boolean,
): Promise<CapabilityRoomRouteResult> {
  const { authority: store, projectId, nowMs } = registration;
  const viewerRoomId = `view-${randomToken()}`;
  const share = { roomId: record.roomId, viewerRoomId };
  if (!(await bindShare(store, record.createdBy, projectId, share))) return fail(403, "forbidden");

  let createdParent = false;
  if (registerParent) {
    if (store.create) createdParent = await store.create(record);
    else {
      await store.put(record);
      createdParent = true;
    }
  }
  const parent = await store.get(record.roomId);
  if (
    !parent || parent.kind !== "share" || parent.createdBy !== record.createdBy ||
    !isActiveCapabilityRoom(parent, nowMs) ||
    (parent.projectId !== undefined && parent.projectId !== projectId)
  ) return fail(403, "forbidden");
  const alias: CapabilityRoomRecord = {
    version: 1,
    roomId: viewerRoomId,
    kind: "share-viewer",
    managedShare: true,
    createdBy: parent.createdBy,
    createdAtMs: parent.createdAtMs,
    projectId,
    viewerForRoomId: parent.roomId,
  };
  if (store.create) {
    if (!(await store.create(alias))) return fail(409, "share-changed");
  } else await store.put(alias);
  if (!isLiveViewerParent(await store.get(parent.roomId), alias, nowMs)) {
    await store.remove(viewerRoomId).catch(() => undefined);
    return fail(403, "forbidden");
  }
  const result = await publishHumanShare(registration, share, record.createdBy);
  if (result.status !== 200 || result.body.viewerRoomId !== viewerRoomId) {
    await store.remove(viewerRoomId).catch(() => undefined);
    // A concurrent retry of the same room may have won with its own viewer ID.
    if (createdParent && (result.status !== 200 || result.body.roomId !== record.roomId)) {
      const current = await store.readProjectShare(record.createdBy, projectId);
      if (current?.kind !== "active" || current.roomId !== record.roomId)
        await store.remove(record.roomId).catch(() => undefined);
    }
  }
  return result;
}

/** Validated registration request, or null (one constant `invalid` for all faults). */
function parseRegisterBody(
  body: unknown,
  { allowConnector, allowCopy, allowHumanShare }: {
    allowConnector?: boolean;
    allowCopy?: boolean;
    allowHumanShare?: boolean;
  },
): {
  roomId: string;
  kind: CapabilityRoomKind;
  projectId?: string;
  reviewMode?: ConnectorReviewMode;
  projectName?: string;
  humanShare?: true;
} | null {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return null;
  const { roomId, kind, projectId, reviewMode, projectName, humanShare } =
    body as Record<string, unknown>;
  if (!isCapabilityRoomId(roomId)) return null;
  if (
    humanShare !== undefined &&
    (!allowHumanShare || humanShare !== true || kind !== "share" ||
      !isShareProjectId(projectId))
  )
    return null;
  if (
    projectName !== undefined &&
    (!isProjectReplicaKind(kind) || !isProjectName(projectName))
  )
    return null;
  if (kind === "connector") {
    // A connector room IS a project's grant: it must name the project, and
    // its review mode defaults to the safe one.
    if (!allowConnector || projectId === undefined) return null;
    if (reviewMode !== undefined && !isReviewMode(reviewMode)) return null;
  } else if (kind === "copy") {
    // A copy room is a project's replica and carries no grant.
    if (!allowCopy || projectId === undefined || reviewMode !== undefined)
      return null;
  } else if (
    (kind !== "share" && kind !== "control") ||
    reviewMode !== undefined
  )
    return null;
  if (projectId !== undefined) {
    if (!isShareProjectId(projectId)) {
      return null;
    }
    return isProjectReplicaKind(kind)
      ? {
          roomId,
          kind,
          projectId,
          ...(kind === "connector" ? { reviewMode: reviewMode ?? "ask" } : {}),
          ...(projectName !== undefined ? { projectName } : {}),
        }
      : { roomId, kind, projectId, ...(humanShare === true ? { humanShare } : {}) };
  }
  return { roomId, kind };
}

/**
 * Registration-time GC (the design's only sweep — no background timer): drop
 * EXPIRED control records (their session is gone; the file is dead weight).
 * Revocation TOMBSTONES are deliberately NOT collected here: a tombstone is
 * the only thing standing between a revoked roomId and its re-registration.
 * Their growth is bounded on the REVOKE side instead — a per-user FIFO cap
 * ({@link TOMBSTONE_CAP_PER_USER}, see pruneTombstones) so a register→revoke
 * loop cannot exhaust the shared volume.
 *
 * RACE SAFETY (M4): `list()` is a snapshot; a candidate may have been
 * re-registered (fresh, ACTIVE) between the snapshot and the remove. Each
 * candidate is therefore RE-READ under its room lock and removed only if it is
 * STILL an expired control record. Errors are swallowed per entry — GC is
 * housekeeping and must never block a registration.
 */
async function gcCapabilityRooms(
  store: CapabilityRoomStore,
  locks: KeyedMutex,
  nowMs: number,
): Promise<void> {
  let all: CapabilityRoomRecord[];
  try {
    all = await store.list();
  } catch {
    return; // housekeeping only — a listing failure must not block registration
  }
  const recordsByRoom = new Map(all.map((record) => [record.roomId, record]));
  for (const candidate of all) {
    if (candidate.revokedAtMs !== undefined) continue; // tombstones live forever
    if (candidate.kind === "share-viewer" && isCapabilityRoomId(candidate.viewerForRoomId)) {
      if (isLiveViewerParent(recordsByRoom.get(candidate.viewerForRoomId), candidate, nowMs)) continue;
      // A second web replica can observe a new alias before its parent is
      // published. Leave recent aliases alone while that registration finishes.
      if (nowMs - candidate.createdAtMs < ORPHAN_VIEWER_GRACE_MS) continue;
      // Reclaim orphan aliases after a crash or interrupted revoke. Registration
      // holds the alias lock from its first write through the parent's commit.
      await locks.run(`room:${candidate.roomId}`, async () => {
        const alias = await store.get(candidate.roomId);
        if (alias?.kind !== "share-viewer" || !isCapabilityRoomId(alias.viewerForRoomId)) return;
        const parent = await store.get(alias.viewerForRoomId);
        if (!isLiveViewerParent(parent, alias, nowMs)) await store.remove(alias.roomId);
      }).catch(() => undefined);
      continue;
    }
    if (
      candidate.kind !== "control" ||
      typeof candidate.expiresAtMs !== "number" ||
      !(candidate.expiresAtMs <= nowMs)
    ) {
      continue; // not an expired control record (NaN/garbage expiry → leave it)
    }
    try {
      await locks.run(`room:${candidate.roomId}`, async () => {
        // Re-read under the room lock (M4): only remove what is STILL an
        // expired, unrevoked control record — never a record that a concurrent
        // registration just refreshed (active) or a revoke just tombstoned.
        const current = await store.get(candidate.roomId);
        if (
          current !== null &&
          current.revokedAtMs === undefined &&
          current.kind === "control" &&
          typeof current.expiresAtMs === "number" &&
          current.expiresAtMs <= nowMs
        ) {
          await store.remove(candidate.roomId);
        }
      });
    } catch {
      // skip this entry; GC is best-effort
    }
  }
}

export function isLiveViewerParent(
  parent: CapabilityRoomRecord | null | undefined,
  alias: CapabilityRoomRecord,
  nowMs: number,
): parent is CapabilityRoomRecord {
  return parent?.kind === "share" &&
    parent.createdBy === alias.createdBy &&
    parent.roomId === alias.viewerForRoomId &&
    parent.createdAtMs === alias.createdAtMs &&
    isActiveCapabilityRoom(parent, nowMs);
}

/**
 * Register (or idempotently re-affirm) a capability room. Decision order:
 *
 *   1. Validate the body (namespace-gated roomId, known kind, bounded projectId).
 *   2. Serialize on the USER lock (HIGH-2: the cap check below is
 *      count-then-write; without per-user serialization N concurrent POSTs for
 *      distinct roomIds at cap-1 would ALL pass the count and over-shoot).
 *   3. GC expired control records (tombstones are never collected).
 *   4. Under the ROOM lock: a REVOKED roomId can never come back — tombstones
 *      reject resurrection. An ACTIVE record is idempotent for the SAME
 *      createdBy+kind (re-POST → ok, no rewrite); anyone/anything else →
 *      constant `forbidden`. An EXPIRED (non-revoked) record may be
 *      re-registered by its ORIGINAL creator only.
 *   5. Caps: ≤128 active share/control/connector rooms/user, ≤8 active control
 *      rooms/user, ≤32 connected projects/user, ≤1024 server copies/user, and
 *      ONE active replica room (connector or copy) per project.
 *   6. Write: control rooms expire AT THE SESSION'S EXPIRY; share, connector
 *      and copy rooms carry no default expiry (revocation/abandonment ends them).
 */
export async function registerCapabilityRoom(
  store: CapabilityRoomStore,
  input: RegisterCapabilityRoomInput,
): Promise<CapabilityRoomRouteResult> {
  const parsed = parseRegisterBody(input.body, input);
  if (parsed === null) return fail(400, "invalid");
  const { roomId, kind, projectId, reviewMode, projectName } = parsed;
  const locks = locksFor(store);

  // HIGH-2: the whole GC + existence-check + cap-count + write sequence runs
  // under this user's lock, so one user's registrations are strictly serial.
  // Managed links also publish their revision through the shared store's CAS.
  return locks.run(`user:${input.userId}`, async () => {
    await gcCapabilityRooms(store, locks, input.nowMs);
    const humanProjectId = parsed.humanShare ? projectId : undefined;
    const observed =
      projectId !== undefined && kind !== "control"
        ? await store.readProjectShare?.(input.userId, projectId) ?? null
        : null;
    if (observed?.kind === "deleted") return fail(410, "project-deleted");
    let registration: HumanShareRegistration | undefined;
    if (humanProjectId !== undefined) {
      const authority = projectShareAuthority(store);
      registration = { authority, projectId: humanProjectId, observed, nowMs: input.nowMs };
      if (observed?.kind === "active") {
        const share = await activeHumanShare(authority, observed, input.userId, humanProjectId, input.nowMs);
        if (share) {
          await authority.appendProjectShare(input.userId, humanProjectId, observed);
          return { status: 200, body: { ok: true, ...share } };
        }
      } else if (observed === null) {
        const associated = await associatedHumanShares(
          store, input.userId, humanProjectId, input.nowMs,
        );
        if (associated.length) {
          for (const share of associated) {
            if (!(await bindShare(authority, input.userId, humanProjectId, share)))
              return fail(403, "forbidden");
          }
          return publishHumanShare(registration, associated[0]!, input.userId);
        }
      }
    }

    // The room lock pairs every read-decide-write on ONE record (register vs
    // revoke vs GC re-read) so no interleaving can resurrect or double-write.
    return locks.run(`room:${roomId}`, async () => {
      const existing = await store.get(roomId);
      if (!registration) {
        const binding = await store.readProjectShareRoom?.(roomId);
        if (binding) {
          if (
            kind !== "share" || binding.userId !== input.userId ||
            (projectId !== undefined && projectId !== binding.projectId)
          ) return fail(403, "forbidden");
          const current = await store.readProjectShare?.(binding.userId, binding.projectId);
          if (current?.kind === "deleted") return fail(410, "project-deleted");
          if (
            current?.kind !== "active" || current.roomId !== roomId ||
            !existing || existing.kind !== "share" || existing.createdBy !== binding.userId ||
            (existing.projectId !== undefined && existing.projectId !== binding.projectId) ||
            !isActiveCapabilityRoom(existing, input.nowMs)
          ) return fail(403, "forbidden");
          return ok();
        }
        if (existing?.managedShare) return fail(403, "forbidden");
      }
      if (registration && observed !== null &&
        (existing || await registration.authority.readProjectShareRoom(roomId))
      ) return fail(409, "share-changed");
      if (existing !== null) {
        if (existing.revokedAtMs !== undefined) return fail(403, "forbidden"); // no resurrection
        if (isActiveCapabilityRoom(existing, input.nowMs)) {
          if (existing.createdBy !== input.userId || existing.kind !== kind)
            return fail(403, "forbidden");
          if (!registration) {
            if (projectId !== undefined && kind !== "control" && existing.projectId !== projectId)
              return fail(403, "forbidden");
            return ok();
          }
          if (existing.projectId !== undefined && existing.projectId !== registration.projectId)
            return fail(403, "forbidden");
          return putHumanShare(registration, existing, false);
        }
        // Expired (or malformed-inactive) and not revoked: only the original
        // creator may claim the id again — a fresh record is written below.
        if (existing.createdBy !== input.userId) return fail(403, "forbidden");
      }

      const records = await store.list();
      if (
        kind === "copy" &&
        records.some(
          (r) =>
            r.createdBy === input.userId &&
            r.projectId === projectId &&
            r.copyDisabled,
        )
      )
        return fail(403, "forbidden");
      const mine = records.filter(
        (r) =>
          r.createdBy === input.userId &&
          r.kind !== "share-viewer" &&
          isActiveCapabilityRoom(r, input.nowMs),
      );
      const copies = mine.filter((r) => r.kind === "copy");
      if (
        kind !== "copy" &&
        mine.length - copies.length >= MAX_ACTIVE_CAPABILITY_ROOMS_PER_USER
      )
        return fail(409, "cap-exceeded");
      if (
        kind === "control" &&
        mine.filter((r) => r.kind === "control").length >=
          MAX_ACTIVE_CONTROL_ROOMS_PER_USER
      ) {
        return fail(409, "cap-exceeded");
      }
      if (isProjectReplicaKind(kind)) {
        // One room per project: a second would leave two server replicas of
        // the same project, and nothing could tell which is current.
        if (
          mine.some(
            (r) => isProjectReplicaKind(r.kind) && r.projectId === projectId,
          )
        )
          return fail(409, "exists");
        const cap =
          kind === "copy"
            ? MAX_ACTIVE_COPY_ROOMS_PER_USER
            : MAX_ACTIVE_CONNECTOR_ROOMS_PER_USER;
        if (mine.filter((r) => r.kind === kind).length >= cap)
          return fail(409, "cap-exceeded");
      }

      const record: CapabilityRoomRecord = {
        version: 1,
        roomId,
        kind,
        createdBy: input.userId,
        createdAtMs: input.nowMs,
        ...(registration ? { managedShare: true as const } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(reviewMode !== undefined ? { reviewMode } : {}),
        ...(kind === "connector" && input.createdByTokenId
          ? { createdByTokenId: input.createdByTokenId } : {}),
        ...(projectName !== undefined ? { projectName } : {}),
        ...(kind === "control"
          ? { expiresAtMs: input.sessionExpiresAtMs }
          : {}),
      };
      if (registration) return putHumanShare(registration, record, true);
      await store.put(record);
      if (
        projectId !== undefined && kind !== "control" &&
        (await store.readProjectShare?.(input.userId, projectId))?.kind === "deleted"
      ) {
        await store.put({ ...record, revokedAtMs: input.nowMs, revokedBy: input.userId });
        return fail(410, "project-deleted");
      }
      return ok();
    });
  });
}

export interface RevokeCapabilityRoomInput {
  /** The roomId from the URL param (UNTRUSTED). */
  roomId: string;
  /** The authenticated session's userId — only the creator may revoke. */
  userId: string;
  nowMs: number;
}

/** End the project's live invitations, or permanently fence its deleted identity. */
export async function revokeProjectHumanShares(
  store: CapabilityRoomStore,
  input: { userId: string; projectId: string; deleteProject: boolean; nowMs: number },
): Promise<CapabilityRoomRouteResult> {
  const authority = projectShareAuthority(store);
  const { userId, projectId, nowMs, deleteProject } = input;
  const associated = await associatedHumanShares(store, userId, projectId, nowMs);
  const roomIds = new Set<string>();
  for (const share of associated) {
    if (!(await bindShare(authority, userId, projectId, share)))
      return fail(403, "forbidden");
    roomIds.add(share.roomId);
  }

  let committed = false;
  for (let attempt = 0; attempt < 32; attempt++) {
    const current = await authority.readProjectShare(userId, projectId);
    if (current?.kind === "deleted") {
      // This may be an idempotent retry or another writer's visible link before
      // its directory barrier. Confirm its durability before acknowledging it.
      await authority.appendProjectShare(userId, projectId, current);
      committed = true;
      break;
    }
    if (current?.kind === "active") roomIds.add(current.roomId);
    if (await authority.appendProjectShare(userId, projectId, {
      revision: (current?.revision ?? 0) + 1,
      kind: deleteProject ? "deleted" : "stopped",
    })) {
      committed = true;
      break;
    }
  }
  if (!committed) return fail(409, "share-changed");

  // The revision fences every bound credential before physical cleanup. Only
  // Delete may also revoke project-tagged Agent Access or server replica rooms.
  const retiringRooms = new Set(roomIds);
  if (deleteProject) {
    for (const record of await store.list()) {
      if (
        record.createdBy === userId && record.projectId === projectId &&
        (record.kind === "share" || isProjectReplicaKind(record.kind)) &&
        isActiveCapabilityRoom(record, nowMs)
      ) retiringRooms.add(record.roomId);
    }
  }
  for (const roomId of retiringRooms)
    await revokeCapabilityRoom(store, { userId, roomId, nowMs });
  return { status: 200, body: { ok: true, roomIds: [...roomIds] } };
}

/**
 * Revoke a capability room: write the TOMBSTONE (the record stays — FOREVER;
 * tombstones are excluded from GC, so a revoked roomId can never be
 * re-registered). Only the creator may revoke; an unknown room and a room
 * someone else created answer IDENTICALLY (`404 unknown`) so revoke can't be
 * used as an existence/ownership oracle. Revoking an already-revoked own room
 * is idempotent (`ok`). Revocation denies new joins immediately. The relay
 * periodically rechecks live share connections and closes them after
 * revocation (see docs/security-model.md).
 *
 * The whole flow runs under the USER lock (the same one registration holds —
 * the tombstone-cap prune below is a count-then-delete that must not race a
 * concurrent revoke by the same user), and the get→put on the record itself
 * under the ROOM lock (user→room, the one nesting order — no deadlock), so it
 * cannot interleave with a concurrent registration or GC sweep of the same
 * record.
 */
export async function revokeCapabilityRoom(
  store: CapabilityRoomStore,
  input: RevokeCapabilityRoomInput,
): Promise<CapabilityRoomRouteResult> {
  if (!isCapabilityRoomId(input.roomId)) return fail(404, "unknown");
  const locks = locksFor(store);
  return locks.run(`user:${input.userId}`, async () => {
    const result = await locks.run(`room:${input.roomId}`, async () => {
      const existing = await store.get(input.roomId);
      if (existing === null || existing.createdBy !== input.userId)
        return fail(404, "unknown");
      if (existing.revokedAtMs === undefined) {
        await store.put({
          ...existing,
          revokedAtMs: input.nowMs,
          revokedBy: input.userId,
        });
      }
      if (existing.kind === "share") {
        const aliases = await store.list().catch(() => []);
        for (const alias of aliases) {
          if (
            alias.kind === "share-viewer" &&
            alias.viewerForRoomId === existing.roomId &&
            alias.createdBy === existing.createdBy &&
            alias.createdAtMs === existing.createdAtMs
          ) await store.remove(alias.roomId).catch(() => undefined);
        }
      }
      return ok();
    });
    // A NEW tombstone may have pushed this user over the retention cap —
    // FIFO-prune their oldest. (Only a fresh write can grow the count, but the
    // prune is idempotent housekeeping; running it after an idempotent re-
    // revoke would simply find nothing to do.)
    if (result.status === 200)
      await pruneTombstones(store, locks, input.userId);
    return result;
  });
}

/** Change the account preference under the same lock as automatic registration. */
export async function setProjectCopyPreference(
  store: CapabilityRoomStore,
  input: { userId: string; nowMs: number; body: unknown },
): Promise<CapabilityRoomRouteResult> {
  const { projectId, localOnly, roomId, expectedRoom } = (input.body ?? {}) as Record<
    string,
    unknown
  >;
  if (
    typeof localOnly !== "boolean" ||
    typeof projectId !== "string" ||
    !parseRegisterBody({ kind: "copy", projectId, roomId }, { allowCopy: true }) ||
    !isCapabilityRoomId(roomId)
  )
    return fail(400, "invalid");
  const locks = locksFor(store);
  return locks.run(`user:${input.userId}`, async () => {
    if ((await store.readProjectShare?.(input.userId, projectId))?.kind === "deleted")
      return fail(410, "project-deleted");
    const records = (await store.list()).filter(
      (r) => r.createdBy === input.userId,
    );
    const preferences = records.filter((r) => r.copyDisabled);
    const previous = preferences.find((r) => r.projectId === projectId);
    const active = records.find(
      (r) =>
        r.projectId === projectId &&
        isProjectReplicaKind(r.kind) &&
        isActiveCapabilityRoom(r, input.nowMs),
    );
    // Older clients omit the compare guard. New clients verify a particular
    // replica (or its absence) before asking to remove the server side.
    if (localOnly && expectedRoom !== undefined &&
        ((active?.roomId ?? null) !== expectedRoom || active?.kind === "connector"))
      return fail(409, "exists");
    if (
      localOnly &&
      !previous &&
      preferences.length >= MAX_ACTIVE_COPY_ROOMS_PER_USER
    )
      return fail(409, "cap-exceeded");
    if (localOnly && (active || !previous)) {
      const id = active?.roomId ?? roomId;
      const result = await locks.run(`room:${id}`, async () => {
        if (!active && (await store.get(id))) return fail(409, "exists");
        await store.put({
          ...(active ?? {
            version: 1 as const,
            roomId: id,
            kind: "copy" as const,
            projectId,
            createdBy: input.userId,
            createdAtMs: input.nowMs,
          }),
          revokedAtMs: input.nowMs,
          revokedBy: input.userId,
          ...(!previous ? { copyDisabled: true as const } : {}),
        });
        return ok();
      });
      if (result.status !== 200) return result;
    } else if (!localOnly && previous) {
      const { copyDisabled: _, ...tombstone } = previous;
      await store.put(tombstone);
    }
    await pruneTombstones(store, locks, input.userId);
    return ok();
  });
}

/** One project the server holds a replica of, as its owner sees it (ADR-0035). */
export interface ProjectReplica {
  /** The durable room the project is synced into: the owner's own capability. */
  roomId: string;
  projectId: string;
  /** The project's name when the room was registered; absent on older records. */
  name?: string;
  /** `connector` when the project is also connected to the hosted connector. */
  kind: "copy" | "connector";
}

/** Every project `userId` has a server replica of, copies and connected alike. */
export function projectReplicas(
  records: readonly CapabilityRoomRecord[],
  userId: string,
  nowMs: number,
): ProjectReplica[] {
  const out: (ProjectReplica & { createdAtMs: number })[] = [];
  for (const r of records) {
    if (
      !isProjectReplicaKind(r.kind) ||
      r.createdBy !== userId ||
      typeof r.projectId !== "string" ||
      !isActiveCapabilityRoom(r, nowMs)
    )
      continue;
    out.push({
      roomId: r.roomId,
      projectId: r.projectId,
      ...(isProjectName(r.projectName) ? { name: r.projectName } : {}),
      kind: r.kind,
      createdAtMs: r.createdAtMs,
    });
  }
  return out
    .sort(
      (a, b) => a.createdAtMs - b.createdAtMs || (a.roomId < b.roomId ? -1 : 1),
    )
    .map(({ createdAtMs: _, ...replica }) => replica);
}

export interface SetProjectReplicaKindInput {
  /** The roomId from the URL param (UNTRUSTED). */
  roomId: string;
  /** The parsed JSON request body (UNTRUSTED): `{ kind }`. */
  body: unknown;
  userId: string;
  nowMs: number;
}

/**
 * Turn a project's copy room into a connector room, or back (ADR-0035). The
 * room and its stored replica stay as they are: connecting a project must not
 * empty the server copy, and disconnecting it must not either. Only the
 * creator may switch, only while the room is an ACTIVE replica room; every
 * other case answers the same `404 unknown` as revoke (no ownership oracle).
 * A room that becomes a connector room starts in Ask, and one that becomes a
 * copy room loses its review mode with its grant.
 */
export async function setProjectReplicaKind(
  store: CapabilityRoomStore,
  input: SetProjectReplicaKindInput,
): Promise<CapabilityRoomRouteResult> {
  const kind = (input.body as { kind?: unknown } | null)?.kind;
  if (!isProjectReplicaKind(kind)) return fail(400, "invalid");
  if (!isCapabilityRoomId(input.roomId)) return fail(404, "unknown");
  const locks = locksFor(store);
  return locks.run(`user:${input.userId}`, () =>
    locks.run(`room:${input.roomId}`, async () => {
      const existing = await store.get(input.roomId);
      if (
        existing === null ||
        existing.createdBy !== input.userId ||
        !isProjectReplicaKind(existing.kind) ||
        !isActiveCapabilityRoom(existing, input.nowMs)
      )
        return fail(404, "unknown");
      if (existing.kind === kind) return ok();
      if (
        kind === "copy" &&
        (await store.list()).some(
          (r) =>
            r.createdBy === input.userId &&
            r.projectId === existing.projectId &&
            r.copyDisabled,
        )
      ) {
        await store.put({
          ...existing,
          revokedAtMs: input.nowMs,
          revokedBy: input.userId,
        });
        return ok();
      }
      if (kind === "connector") {
        const connected = (await store.list()).filter(
          (r) =>
            r.kind === "connector" &&
            r.createdBy === input.userId &&
            isActiveCapabilityRoom(r, input.nowMs),
        );
        if (connected.length >= MAX_ACTIVE_CONNECTOR_ROOMS_PER_USER)
          return fail(409, "cap-exceeded");
      }
      const { reviewMode: _, ...rest } = existing;
      await store.put({
        ...rest,
        kind,
        ...(kind === "connector" ? { reviewMode: "ask" as const } : {}),
      });
      return ok();
    }),
  );
}

/**
 * Relabel a project's replica room after a rename, so a browser that restores
 * the project names it as its owner last did. Same access rule and the same
 * `404 unknown` as {@link setProjectReplicaKind}.
 */
export async function setProjectReplicaName(
  store: CapabilityRoomStore,
  input: SetProjectReplicaKindInput,
): Promise<CapabilityRoomRouteResult> {
  const name = (input.body as { name?: unknown } | null)?.name;
  if (!isProjectName(name)) return fail(400, "invalid");
  if (!isCapabilityRoomId(input.roomId)) return fail(404, "unknown");
  return locksFor(store).run(`room:${input.roomId}`, async () => {
    const existing = await store.get(input.roomId);
    if (
      existing === null ||
      existing.createdBy !== input.userId ||
      !isProjectReplicaKind(existing.kind) ||
      !isActiveCapabilityRoom(existing, input.nowMs)
    )
      return fail(404, "unknown");
    await store.put({ ...existing, projectName: name });
    return ok();
  });
}

/** One connected project, as its owner sees it (ADR-0033 §1, §3). */
export interface ConnectedProject {
  /** The durable room the project is synced into — the owner's own capability. */
  roomId: string;
  projectId: string;
  /** The project's name when it was connected; absent on older records. */
  name?: string;
  reviewMode: ConnectorReviewMode;
  connectedAtMs: number;
  createdByTokenId?: string;
}

/** Whether this room is a project that `userId` connected and that is still connected. */
export function isConnectedProject(
  r: CapabilityRoomRecord,
  userId: string,
  nowMs: number,
): r is CapabilityRoomRecord & { projectId: string } {
  return (
    r.kind === "connector" &&
    r.createdBy === userId &&
    typeof r.projectId === "string" &&
    isActiveCapabilityRoom(r, nowMs)
  );
}

/** The projects `userId` currently has connected to the hosted connector. */
export async function listConnectedProjects(
  store: CapabilityRoomStore,
  userId: string,
  nowMs: number,
): Promise<ConnectedProject[]> {
  const out: ConnectedProject[] = [];
  for (const r of await store.list()) {
    if (!isConnectedProject(r, userId, nowMs)) continue;
    out.push({
      roomId: r.roomId,
      projectId: r.projectId,
      ...(isProjectName(r.projectName) ? { name: r.projectName } : {}),
      reviewMode: isReviewMode(r.reviewMode) ? r.reviewMode : "ask",
      connectedAtMs: r.createdAtMs,
      ...(r.createdByTokenId ? { createdByTokenId: r.createdByTokenId } : {}),
    });
  }
  // Oldest first; two connected in the same millisecond keep a fixed order
  // instead of the directory listing's.
  return out.sort(
    (a, b) =>
      a.connectedAtMs - b.connectedAtMs || (a.roomId < b.roomId ? -1 : 1),
  );
}

export interface SetConnectorReviewModeInput {
  /** The roomId from the URL param (UNTRUSTED). */
  roomId: string;
  /** The parsed JSON request body (UNTRUSTED — validated here). */
  body: unknown;
  userId: string;
  nowMs: number;
}

/**
 * Switch a connected project between Ask and Auto. Only its creator may, and
 * only while the room is an ACTIVE connector room; every other case answers
 * the same `404 unknown` as revoke (no ownership oracle). The connector
 * re-reads the record on every call, so the switch takes effect on the next
 * one — this is the grant's kill switch (ADR-0033 §4).
 */
export async function setConnectorReviewMode(
  store: CapabilityRoomStore,
  input: SetConnectorReviewModeInput,
): Promise<CapabilityRoomRouteResult> {
  const mode =
    typeof input.body === "object" && input.body !== null
      ? (input.body as Record<string, unknown>)["reviewMode"]
      : undefined;
  if (!isReviewMode(mode)) return fail(400, "invalid");
  if (!isCapabilityRoomId(input.roomId)) return fail(404, "unknown");
  const locks = locksFor(store);
  return locks.run(`user:${input.userId}`, () =>
    locks.run(`room:${input.roomId}`, async () => {
      const existing = await store.get(input.roomId);
      if (
        existing === null ||
        existing.createdBy !== input.userId ||
        existing.kind !== "connector" ||
        !isActiveCapabilityRoom(existing, input.nowMs)
      )
        return fail(404, "unknown");
      if (existing.reviewMode !== mode)
        await store.put({ ...existing, reviewMode: mode });
      return ok();
    }),
  );
}

/**
 * Keep at most {@link TOMBSTONE_CAP_PER_USER} tombstones per user, deleting
 * the OLDEST (by `revokedAtMs`, roomId tie-break) beyond the cap. Runs under
 * the caller's USER lock; each deletion re-reads its record under the ROOM
 * lock and only removes what is STILL this user's tombstone (the same M4
 * discipline as the GC sweep). Best-effort: a prune failure never fails the
 * revoke that triggered it.
 */
async function pruneTombstones(
  store: CapabilityRoomStore,
  locks: KeyedMutex,
  userId: string,
): Promise<void> {
  let mine: CapabilityRoomRecord[];
  try {
    mine = (await store.list()).filter(
      (r) =>
        r.createdBy === userId &&
        r.revokedAtMs !== undefined &&
        !r.copyDisabled,
    );
  } catch {
    return; // housekeeping only
  }
  if (mine.length <= TOMBSTONE_CAP_PER_USER) return;
  const oldestFirst = [...mine].sort((a, b) => {
    const at = typeof a.revokedAtMs === "number" ? a.revokedAtMs : 0;
    const bt = typeof b.revokedAtMs === "number" ? b.revokedAtMs : 0;
    return at !== bt ? at - bt : a.roomId < b.roomId ? -1 : 1;
  });
  const victims = oldestFirst.slice(0, mine.length - TOMBSTONE_CAP_PER_USER);
  for (const victim of victims) {
    try {
      await locks.run(`room:${victim.roomId}`, async () => {
        const current = await store.get(victim.roomId);
        if (
          current !== null &&
          current.createdBy === userId &&
          current.revokedAtMs !== undefined
        ) {
          await store.remove(victim.roomId);
        }
      });
    } catch {
      // skip this victim; best-effort
    }
  }
}
