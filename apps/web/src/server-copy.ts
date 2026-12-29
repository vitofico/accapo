import { localProjectDbName } from "./project-db-name.js";
/**
 * Browser side of server copies (ADR-0035): on a signed-in deployment every
 * project is kept on the server unless the person opts it out, so clearing the
 * browser's data no longer destroys the only copy.
 *
 * A project's copy lives in a durable `copy` room on the relay, registered for
 * the signed-in account. It is a replica and carries no grant: the hosted
 * connector cannot see it. Connecting the project turns the same room into a
 * connector room (hosted-connector.ts), so there is always exactly one server
 * replica per project.
 *
 * Every entry point is gated on {@link serverCopyEnabled}. Without an account
 * nothing here touches the network and a project stays in the browser only.
 * Pure of React (injectable fetch, socket and draft store).
 */
import { syncCopyAssets } from "./server-copy-assets.js";
import { startStallTimeout } from "./stall-timeout.js";
import * as Y from "yjs";
import {
  CollabProject,
  type CollabConnection,
  type WebSocketLike,
} from "@galley/collab";
import { isCapabilityRoomId, isProjectReplicaKind } from "@galley/shared";
import { isAuthEnabled } from "./auth-gate.js";
import {
  timeoutSignal,
  type CapabilityFetch,
} from "./capability-rooms-client.js";
import {
  createIndexeddbDraftStore,
  type DraftStore,
} from "./collab-session.js";
import {
  call,
  ERROR_EXISTS,
  connectProject,
  disconnectProject,
  openConnectorReplica,
  type ConnectorResult,
} from "./hosted-connector.js";
import { mintShareRoom } from "./share.js";
import type { IdbProjectStore } from "./idb-project-store.js";
import { pendingProjectDeletions } from "./project-deletion.js";

/** One project the server holds a replica of, as its owner sees it. */
export interface ServerCopy {
  roomId: string;
  projectId: string;
  /** The project's name when the copy was first kept (a label). */
  name?: string;
  /** `connector` when the project is also connected to the hosted connector. */
  kind: "copy" | "connector";
}

/** Whether this deployment keeps server copies (sign-in + a persisting relay). */
export function serverCopyEnabled(
  config: unknown = (globalThis as { __GALLEY_CONFIG__?: unknown })
    .__GALLEY_CONFIG__,
): boolean {
  return (
    isAuthEnabled(config) &&
    (config as { serverCopy?: unknown }).serverCopy === true
  );
}

const ERROR_GENERIC =
  "The server did not answer. Nothing was changed; try again.";

const defaultFetch = (): CapabilityFetch => fetch as unknown as CapabilityFetch;

function parseCopy(value: unknown): ServerCopy | null {
  if (typeof value !== "object" || value === null) return null;
  const { roomId, projectId, name, kind } = value as Record<string, unknown>;
  if (
    !isCapabilityRoomId(roomId) ||
    typeof projectId !== "string" ||
    !isProjectReplicaKind(kind)
  )
    return null;
  return {
    roomId,
    projectId,
    ...(typeof name === "string" ? { name } : {}),
    kind,
  };
}

/** The signed-in person's server copies. Malformed rows are dropped. */
export async function listServerCopies(
  fetchImpl: CapabilityFetch = defaultFetch(),
  requireLocalOnly = false,
): Promise<ConnectorResult<{ copies: ServerCopy[]; localOnly: string[] }>> {
  const res = await call("/auth/project-replicas", undefined, fetchImpl);
  if (!res.ok) return res;
  const payload = res.json as
    | { replicas?: unknown; localOnly?: unknown }
    | undefined;
  const rows = payload?.replicas;
  if (!Array.isArray(rows)) return { ok: false, error: ERROR_GENERIC };
  const localOnly = Array.isArray(payload?.localOnly)
    ? payload.localOnly.filter(
        (value): value is string => typeof value === "string",
      )
    : [];
  if (
    requireLocalOnly &&
    (!Array.isArray(payload?.localOnly) ||
      localOnly.length !== payload.localOnly.length)
  ) {
    return { ok: false, error: ERROR_GENERIC };
  }
  return {
    ok: true,
    localOnly,
    copies: rows.flatMap((row) => parseCopy(row) ?? []),
  };
}

/** Fetch authoritative exclusions for an explicit search that sends project text. */
export async function listAccountLocalOnlyForSearch(
  accountId: string,
  signal: AbortSignal,
): Promise<Set<string>> {
  const listed = await listServerCopies(
    (path, init) =>
      fetch(path, {
        ...init,
        headers: { "x-galley-expected-account": accountId },
        cache: "no-store",
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      }),
    true,
  );
  if (!listed.ok) {
    throw new Error(
      "Could not check which projects are device-only. Try searching again.",
    );
  }
  for (const id of listed.localOnly) rememberSearchDeviceOnly(id);
  return new Set(listed.localOnly);
}

/** A project name as the registry accepts it: one line, at most 120 characters. */
const projectName = (name: string): string =>
  name
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, 120);

export function saveCopyPreference(projectId: string, localOnly: boolean, expectedRoom:string|null = null, fetchImpl:CapabilityFetch = defaultFetch()) {
  return call(
    "/auth/project-replicas/preference",
    { projectId, localOnly, roomId: mintShareRoom(), ...(localOnly ? {expectedRoom} : {}) },
    fetchImpl,
  );
}

/** Register a copy room for a project. It fills when the project is synced. */
export async function keepServerCopy(
  projectId: string,
  name: string,
  fetchImpl: CapabilityFetch = defaultFetch(),
): Promise<ConnectorResult<{ copy: ServerCopy }>> {
  let roomId: string;
  try {
    roomId = mintShareRoom(); // CSPRNG-backed; throws without a secure source
  } catch {
    return { ok: false, error: ERROR_GENERIC };
  }
  const label = projectName(name);
  const res = await call(
    "/auth/capability-rooms",
    {
      roomId,
      kind: "copy",
      projectId,
      ...(label !== "" ? { projectName: label } : {}),
    },
    fetchImpl,
  );
  if (!res.ok) {
    if (res.error !== ERROR_EXISTS) return res;
    // A page or tab that was closed or reloaded had just registered it: use that one.
    const listed = await listServerCopies(fetchImpl);
    const copy = listed.ok ? listed.copies.find((c) => c.projectId === projectId) : undefined;
    return copy ? { ok: true, copy } : res;
  }
  return {
    ok: true,
    copy: {
      roomId,
      projectId,
      ...(label !== "" ? { name: label } : {}),
      kind: "copy",
    },
  };
}

/** Turn a copy into a connected project, or a connected project back into a copy. */
export async function setServerCopyKind(
  roomId: string,
  kind: ServerCopy["kind"],
  fetchImpl: CapabilityFetch = defaultFetch(),
): Promise<ConnectorResult> {
  const res = await call(
    `/auth/project-replicas/${encodeURIComponent(roomId)}/kind`,
    { kind },
    fetchImpl,
  );
  return res.ok ? { ok: true } : res;
}

/**
 * Keep the copy's label at the project's current name, so a browser that
 * restores it names it as its owner last did. Best-effort: a stale label
 * loses no content.
 */
async function relabelServerCopy(
  copy: ServerCopy,
  name: string,
  fetchImpl: CapabilityFetch,
): Promise<void> {
  const label = projectName(name);
  if (label === "" || label === copy.name) return;
  await call(
    `/auth/project-replicas/${encodeURIComponent(copy.roomId)}/name`,
    { name: label },
    fetchImpl,
  );
}

/** localStorage key: the ids of projects the person keeps in this browser only. */
export const LOCAL_ONLY_KEY = "galley.serverCopy.localOnly.v1";

const RECOVERY_LOCAL_KEY = "galley.serverCopy.recoveredLocal.v1";
const SEARCH_DEVICE_ONLY_PREFIX = "galley.semanticSearch.deviceOnly.v1.";

/** Retain known privacy choices for uploads when this browser switches accounts. */
export function rememberSearchDeviceOnly(
  projectId: string,
  deviceOnly = true,
): void {
  try {
    const key = SEARCH_DEVICE_ONLY_PREFIX + projectId;
    if (deviceOnly) localStorage.setItem(key, "on");
    else localStorage.removeItem(key);
  } catch {
    // A browser refusing metadata writes still has its current account preferences.
  }
}

export function isSearchDeviceOnly(projectId: string): boolean {
  if (isLocalOnly(projectId)) return true;
  try {
    return localStorage.getItem(SEARCH_DEVICE_ONLY_PREFIX + projectId) === "on";
  } catch {
    return false;
  }
}

function localOnlyIds(key = LOCAL_ONLY_KEY): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

/** Whether the person opted this project out of its server copy. */
export function isLocalOnly(projectId: string): boolean {
  return (
    localOnlyIds().includes(projectId) ||
    localOnlyIds(RECOVERY_LOCAL_KEY).includes(projectId)
  );
}

/**
 * Record the per-project opt-out. Throws when it cannot be stored: an opt-out
 * that is forgotten on the next load would put the project back on the server.
 */
export function setLocalOnly(
  projectId: string,
  localOnly: boolean,
  key = LOCAL_ONLY_KEY,
): void {
  const ids = localOnlyIds(key).filter((id) => id !== projectId);
  if (localOnly) ids.push(projectId);
  localStorage.setItem(key, JSON.stringify(ids));
  if (
    !localOnly &&
    key !== RECOVERY_LOCAL_KEY &&
    localOnlyIds(RECOVERY_LOCAL_KEY).includes(projectId)
  )
    setLocalOnly(projectId, false, RECOVERY_LOCAL_KEY);
}

export function keepRecoveredProjectLocal(projectId: string) {
  setLocalOnly(projectId, true, RECOVERY_LOCAL_KEY);
}

/** Upgrade a browser-only opt-out once the user is signed in. A recovered
 * local project is never disclosed to an account by this migration. */
export async function migrateCopyPreference(projectId: string) {
  if (
    !localOnlyIds().includes(projectId) ||
    localOnlyIds(RECOVERY_LOCAL_KEY).includes(projectId)
  )
    return false;
  const result = await saveCopyPreference(projectId, true);
  if (result.ok) setLocalOnly(projectId, false);
  return result.ok;
}

/**
 * The copy room an open project should sync into: the one it has, or a new
 * one unless the person keeps the project in this browser only. Null means
 * the project has no server copy.
 */
export async function ensureServerCopy(
  projectId: string,
  name: string,
  fetchImpl: CapabilityFetch = defaultFetch(),
): Promise<ServerCopy | null> {
  if (pendingProjectDeletions().includes(projectId)) return null;
  if (isLocalOnly(projectId)) {
    await migrateCopyPreference(projectId);
    return null;
  }
  const listed = await listServerCopies(fetchImpl);
  if (!listed.ok) throw new Error(listed.error);
  if (pendingProjectDeletions().includes(projectId) || isLocalOnly(projectId)) return null;
  const existing = listed.copies.find((c) => c.projectId === projectId);
  if (existing !== undefined) {
    await relabelServerCopy(existing, name, fetchImpl);
    return existing;
  }
  if (listed.localOnly.includes(projectId)) return null;
  const kept = await keepServerCopy(projectId, name, fetchImpl);
  if (!kept.ok) throw new Error(kept.error);
  return kept.copy;
}

// Keys end in the project id, which is how deleting a project finds them.
const COPY_CONFIRMED_PREFIX = "galley.copy.confirmed.";
const COPY_CHANGED_PREFIX = "galley.copy.changed.";
const COPY_CONFIRMED_FOR_MS = 24 * 60 * 60 * 1000;

/** Note that this browser's document changed, so its last confirmed copy is out of date. */
export function recordCopyChange(projectId: string): void {
  try {
    localStorage.setItem(COPY_CHANGED_PREFIX + projectId, String(Date.now()));
  } catch {
    // Full storage still allows removal, and without a confirmation the copy is checked.
    try {
      localStorage.removeItem(COPY_CONFIRMED_PREFIX + projectId);
    } catch {
      /* Blocked storage holds no confirmation either. */
    }
  }
}

/**
 * Record every change to the stored document until its store closes, whoever made
 * it, and again once it is written: a copy taken in between lacks it. Loading the
 * document is no change.
 */
export function recordCopyChanges(projectId: string, store: DraftStore): void {
  if (!serverCopyEnabled()) return;
  store.subscribe?.(() => {
    if (store.getState?.().revision) recordCopyChange(projectId);
  });
}

/**
 * Whether the listed copy was confirmed within the last day and nothing in
 * this browser changed since, so the library need not check it again. A
 * project whose changes were never recorded is always checked.
 */
export function isCopyConfirmed(
  held: { id: string; name: string },
  copy: ServerCopy,
  now = Date.now(),
): boolean {
  // A project renamed here still has to rename its copy.
  if (projectName(held.name) !== (copy.name ?? "")) return false;
  try {
    const confirmed: unknown = JSON.parse(
      localStorage.getItem(COPY_CONFIRMED_PREFIX + held.id) ?? "null",
    );
    const changedAt = Number(
      localStorage.getItem(COPY_CHANGED_PREFIX + held.id),
    );
    if (typeof confirmed !== "object" || confirmed === null) return false;
    const { roomId, confirmedAt } = confirmed as Record<string, unknown>;
    return (
      roomId === copy.roomId &&
      typeof confirmedAt === "number" &&
      confirmedAt <= now &&
      now - confirmedAt < COPY_CONFIRMED_FOR_MS &&
      changedAt > 0 &&
      changedAt < confirmedAt
    );
  } catch {
    return false;
  }
}

export type ServerCopyTextState = "uploading" | "unconfirmed" | "server";

/** Keep the saved indicator tied to the most recent document state and link. */
export function watchServerCopyText(
  doc: Y.Doc,
  connection: Pick<
    CollabConnection,
    "onStatus" | "onSynced" | "confirmPersisted"
  >,
  report: (state: ServerCopyTextState) => void,
): () => void {
  let online = false;
  let synced = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let probe: AbortController | undefined;

  const schedule = (delay = 400) => {
    if (timer !== undefined || probe || !online || !synced) return;
    timer = setTimeout(() => {
      timer = undefined;
      const attempt = new AbortController();
      const checked = revision;
      probe = attempt;
      void connection
        .confirmPersisted(8_000, attempt.signal)
        .then((confirmed) => {
          if (attempt.signal.aborted) return;
          probe = undefined;
          if (!confirmed) report("unconfirmed");
          else if (checked === revision) report("server");
          if (!confirmed || checked !== revision)
            schedule(confirmed ? 400 : 4_000);
        });
    }, delay);
  };
  const cancelProbe = () => {
    clearTimeout(timer);
    timer = undefined;
    probe?.abort();
    probe = undefined;
  };
  const changed = () => {
    revision++;
    if (!online || !synced) return;
    report("uploading");
    schedule();
  };
  report("uploading");
  const initial = setTimeout(() => {
    if (!synced) report("unconfirmed");
  }, 8_000);
  const offStatus = connection.onStatus((status) => {
    online = status === "connected";
    if (online) {
      report("uploading");
      schedule();
    } else {
      cancelProbe();
      report("unconfirmed");
    }
  });
  const offSynced = connection.onSynced(() => {
    clearTimeout(initial);
    synced = true;
    online = true;
    schedule();
  });
  doc.on("update", changed);
  return () => {
    clearTimeout(initial);
    cancelProbe();
    offSynced();
    offStatus();
    doc.off("update", changed);
  };
}

export { localProjectDbName };

export interface ServerCopySyncDeps {
  verifyAssets?: boolean;
  socketFactory?: (url: string) => WebSocketLike;
  draftStore?: (dbName: string, doc: Y.Doc) => DraftStore;
  /** How long to wait for the relay before giving up. */
  timeoutMs?: number;
  fetchImpl?: CapabilityFetch;
  signal?: AbortSignal;
  /** Called when the text is stored and after each asset, to restart an outer deadline. */
  onProgress?: () => void;
}

const hasContent = (doc: Y.Doc): boolean =>
  Y.decodeStateVector(Y.encodeStateVector(doc)).size > 0;

/** Resolves true once the relay's state has merged, false at the timeout. */
function whenSynced(
  connection: CollabConnection,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    let unsubscribe = () => {};
    const finish = (synced: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      unsubscribe();
      resolve(synced);
    };
    const abort = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    unsubscribe = connection.onSynced(() => finish(true));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) finish(false);
  });
}

/**
 * Bring the server copy of a project that is NOT open up to date, from the
 * document this browser holds, registering the copy first when the project
 * has none. `empty` means the browser holds no document for it yet (a project
 * never opened), so nothing is registered and nothing is kept.
 */
export async function uploadServerCopy(
  held: { id: string; name: string },
  existing: ServerCopy | undefined,
  syncUrl: string,
  deps: ServerCopySyncDeps = {},
): Promise<"synced" | "assets" | "empty" | "failed"> {
  // An edit made from here on may miss the document loaded below.
  const confirmedAt = Date.now();
  const project = new CollabProject();
  const store = (deps.draftStore ?? createIndexeddbDraftStore)(
    localProjectDbName(held.id),
    project.doc,
  );
  let connection: CollabConnection | undefined;
  const controller = new AbortController();
  const stop = () => controller.abort();
  deps.signal?.addEventListener("abort", stop, { once: true });
  if (deps.signal?.aborted) controller.abort();
  const deadline = startStallTimeout(deps.timeoutMs ?? 30_000, stop);
  const progress = () => {
    deadline.progress();
    deps.onProgress?.();
  };
  const signal = controller.signal;
  const fetchImpl: CapabilityFetch = (url, init) =>
    (deps.fetchImpl ?? defaultFetch())(url, { ...init, signal });
  const wait = <T>(promise: Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const abort = () =>
        reject(new Error("Server copy cancelled or timed out"));
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      promise
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", abort));
    });
  try {
    await wait(store.whenSynced);
    signal.throwIfAborted();
    if (!hasContent(project.doc)) return "empty";
    if (pendingProjectDeletions().includes(held.id)) return "failed";
    let copy = existing;
    if (copy === undefined) {
      const kept = await wait(keepServerCopy(held.id, held.name, fetchImpl));
      if (!kept.ok) return "failed";
      copy = kept.copy;
    } else {
      await wait(relabelServerCopy(copy, held.name, fetchImpl));
    }
    signal.throwIfAborted();
    connection = openConnectorReplica(
      project,
      syncUrl,
      copy.roomId,
      deps.socketFactory,
    );
    if (!(await wait(whenSynced(connection, deps.timeoutMs ?? 30_000, signal))))
      return "failed";
    if (!(await wait(connection.confirmPersisted(deps.timeoutMs ?? 30_000))))
      return "failed";
    if (deps.verifyAssets && project.allBinaryFiles().length &&
        !(await import("./blob-session.js")).hostedStorageEnabled()) return "assets";
    progress();
    try {
      await wait(
        syncCopyAssets(project, held.id, syncUrl, copy.roomId, false, signal,
          undefined, undefined, undefined, progress),
      );
    } catch {
      return "assets";
    }
    signal.throwIfAborted();
    try {
      localStorage.setItem(
        COPY_CONFIRMED_PREFIX + held.id,
        JSON.stringify({ confirmedAt, roomId: copy.roomId }),
      );
    } catch {
      /* Confirmation remains valid when optional device storage is unavailable. */
    }
    return "synced";
  } catch {
    return "failed";
  } finally {
    deadline.clear();
    deps.signal?.removeEventListener("abort", stop);
    controller.abort();
    connection?.destroy();
    store.destroy();
    project.destroy();
  }
}

/**
 * Write a project this browser does not hold into its storage, from the
 * server copy. The document is fetched first and stored only once it is
 * whole, so the project never opens on starter content that would then merge
 * into the copy. `empty` means the server holds nothing for it yet.
 */
export async function restoreServerCopy(
  copy: ServerCopy,
  syncUrl: string,
  deps: ServerCopySyncDeps = {},
): Promise<"restored" | "restored-incomplete" | "empty" | "failed"> {
  const project = new CollabProject();
  let connection: CollabConnection | undefined;
  let store: DraftStore | undefined;
  try {
    connection = openConnectorReplica(
      project,
      syncUrl,
      copy.roomId,
      deps.socketFactory,
    );
    if (!(await whenSynced(connection, deps.timeoutMs ?? 30_000)))
      return "failed";
    if (!hasContent(project.doc)) return "empty";
    // Freeze the received revision before attaching browser storage. A new
    // connection will merge later changes when the editor starts.
    connection.destroy();
    connection = undefined;
    if (pendingProjectDeletions().includes(copy.projectId)) return "failed";
    store = (deps.draftStore ?? createIndexeddbDraftStore)(
      localProjectDbName(copy.projectId),
      project.doc,
    );
    await store.whenSynced;
    if (!store.flush) throw new Error("Cannot verify the restored copy on this device.");
    await store.flush();
    // Older copies can have missing bytes. Give the initial asset pass a
    // bounded budget and let the editor resume it after text is available.
    const assetsRestored = await syncCopyAssets(
      project,
      copy.projectId,
      syncUrl,
      copy.roomId,
      true,
      timeoutSignal(10_000),
    ).then(
      () => true,
      () => false,
    );
    return assetsRestored ? "restored" : "restored-incomplete";
  } catch {
    return "failed";
  } finally {
    connection?.destroy();
    store?.destroy();
    project.destroy();
  }
}

/** Keep watching the exact remote through the opt-out. The local merge must
 * not flow back to the server, so hold two distinct documents. */
export async function keepVerifiedLocalCopy(
  copy:ServerCopy, syncUrl:string, deps:ServerCopySyncDeps = {},
):Promise<{ok:true; warning?:string} | {ok:false; error:string}> {
  const remote = new CollabProject();
  const local = new CollabProject();
  let connection:CollabConnection | undefined;
  let store:DraftStore | undefined;
  let submitted = false;
  try {
    if (copy.kind !== "copy" || pendingProjectDeletions().includes(copy.projectId)) throw new Error();
    connection = openConnectorReplica(remote,syncUrl,copy.roomId,deps.socketFactory);
    if (!await whenSynced(connection,deps.timeoutMs ?? 30_000)) throw new Error();
    const revision = remote.revision();
    store = (deps.draftStore ?? createIndexeddbDraftStore)(localProjectDbName(copy.projectId),local.doc);
    await store.whenSynced;
    if (!store.flush) throw new Error();
    Y.applyUpdate(local.doc,Y.encodeStateAsUpdate(remote.doc));
    await store.flush();
    if (!hasContent(local.doc)) throw new Error();
    const localRevision = local.revision();
    const stalled = new AbortController();
    const deadline = startStallTimeout(30_000, () => stalled.abort());
    try {
      await syncCopyAssets(local,copy.projectId,syncUrl,copy.roomId,true,stalled.signal,
        undefined,undefined,undefined,deadline.progress);
    } finally { deadline.clear(); }
    if (hasContent(remote.doc) && !await connection.confirmPersisted(deps.timeoutMs ?? 10_000))
      throw new Error();
    if (remote.revision() !== revision || local.revision() !== localRevision ||
        pendingProjectDeletions().includes(copy.projectId))
      return {ok:false,error:"The project changed during verification. Both copies were kept. Retry after other editors finish."};
    submitted = true;
    const saved = await saveCopyPreference(copy.projectId,true,copy.roomId,deps.fetchImpl);
    connection.destroy();
    connection = undefined;
    if (!saved.ok) return {ok:false,error:"Server change unconfirmed. Reopen Projects and check both copies before retrying."};
    if (remote.revision() !== revision) {
      Y.applyUpdate(local.doc,Y.encodeStateAsUpdate(remote.doc));
      await store.flush();
      return {ok:true,warning:"Another editor made changes during the switch. Received text was saved. Check files and back up work from the other device."};
    }
    return {ok:true};
  } catch {
    return {ok:false,error:submitted
      ? "The switch may have finished, but late edits were not confirmed. Back up work on each device."
      : "Could not verify the latest text and assets here. Both copies were kept. Open the project to back it up and retry."};
  } finally {
    connection?.destroy();
    store?.destroy();
    remote.destroy();
    local.destroy();
  }
}

export async function registerRestoredProject(
  store: Pick<IdbProjectStore, "createProject" | "getProject" | "updateProject" | "addMember">,
  copy: Pick<ServerCopy, "projectId" | "name">,
  userId: string,
) {
  const id = copy.projectId;
  if (pendingProjectDeletions().includes(id)) throw new Error("Resume pending cleanup in Projects first.");
  if (await store.getProject(id)) {
    await store.addMember(id, userId, "owner");
    return;
  }
  await store.createProject({ id, name: copy.name ?? "Restored project", ownerId: userId });
  const now = Date.now();
  await store.updateProject(id, {createdAt: now, updatedAt: now});
}

/**
 * Erase a project's server replica: revoke its room, which the relay then
 * drops and erases. Succeeds when the project has none. NOT best-effort: the
 * caller must know whether the server still holds the project.
 */
export async function eraseServerCopy(
  projectId: string,
  fetchImpl: CapabilityFetch = defaultFetch(),
): Promise<ConnectorResult> {
  const listed = await listServerCopies(fetchImpl);
  if (!listed.ok) return listed;
  const copy = listed.copies.find((c) => c.projectId === projectId);
  return copy === undefined
    ? { ok: true }
    : disconnectProject(copy.roomId, fetchImpl);
}

/**
 * Connect a project to the hosted connector. Where the server already keeps a
 * copy of it, that same replica becomes the connector room, so a project never
 * has two.
 */
export async function connectKeepingCopy(
  projectId: string,
  name: string,
  fetchImpl: CapabilityFetch = defaultFetch(),
): Promise<ConnectorResult> {
  if (!serverCopyEnabled()) return connectProject(projectId, name, fetchImpl);
  const listed = await listServerCopies(fetchImpl);
  if (!listed.ok) return listed;
  const copy = listed.copies.find((c) => c.projectId === projectId);
  return copy === undefined
    ? connectProject(projectId, name, fetchImpl)
    : setServerCopyKind(copy.roomId, "connector", fetchImpl);
}

/**
 * Disconnect a project from the hosted connector. Its replica stays on as a
 * plain server copy, out of the connector's reach, unless this deployment
 * keeps no copies or the person keeps the project in this browser only; then
 * the room is revoked and the replica erased.
 */
export async function disconnectKeepingCopy(
  roomId: string,
  projectId: string,
  fetchImpl: CapabilityFetch = defaultFetch(),
): Promise<ConnectorResult> {
  return serverCopyEnabled() && !isLocalOnly(projectId)
    ? setServerCopyKind(roomId, "copy", fetchImpl)
    : disconnectProject(roomId, fetchImpl);
}
