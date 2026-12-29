/**
 * Browser client for the capability-room registry (#1 slice 2) — the
 * registration/revocation calls Share and Agent Access make against
 * `POST /auth/capability-rooms` when the deployment runs with auth on.
 *
 * AUTH-OFF EQUIVALENCE: every entry point is gated on
 * {@link capabilityAuthActive} (the served runtime-config `auth: true` flag,
 * the same authority the boot gate trusts — never a probe). With auth off —
 * the default local mode — NOTHING here performs any network call, and the
 * registration tracker stays empty, so Share/Agent Access behave byte-for-byte
 * as before.
 *
 * Pure of React and the DOM (injectable fetch, `globalThis` config read), so
 * the Node unit gate exercises everything offline. The tiny module-scope
 * tracker exists so the REGISTRATION INITIATOR (`connectProjectSession` — the
 * host's Share upgrade) and the REGISTRATION OBSERVER (the Share popover,
 * which must hold the link back until success and surface failures) can share
 * one source of truth without threading state through the frozen ProjectApp.
 */
import { isCapabilityRoomId, isShareViewerRoomId } from "@galley/shared";
import { isAuthEnabled } from "./auth-gate.js";

/** The room kinds the registry accepts (mirrors `@galley/shared`). */
export type CapabilityRoomKind = "share" | "control";

export type RegisterCapabilityRoomResult =
  | { ok: true }
  | {
      ok: false;
      error: string;
      /** `unreachable`: the same request can succeed later. `refused`: it cannot. */
      reason?: "unreachable" | "refused";
    };

export interface HumanShare {
  roomId: string;
  viewerRoomId: string;
}

type HumanShareResult =
  | { ok: true; share: HumanShare }
  | { ok: false; error: string; reason?: "deleted" | "changed" };

/** The minimal fetch surface (same shape as auth-gate's `AuthFetch`). */
export type CapabilityFetch = (
  input: string,
  init?: {
    method?: string;
    credentials?: "same-origin";
    cache?: "no-store";
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * Bound every registry call (verification round, LOW): a never-settling fetch
 * would otherwise wedge whatever awaits it — most critically the open_project
 * handoff gate inside the responder drain. 15s is generous for a same-origin
 * JSON POST; an abort maps to the existing generic failure (fail closed).
 */
export const CAPABILITY_FETCH_TIMEOUT_MS = 15_000;

/** `AbortSignal.timeout` where available, else a manual controller; undefined when neither exists. */
export function timeoutSignal(ms: number): AbortSignal | undefined {
  const signalCtor = (
    globalThis as { AbortSignal?: { timeout?: (ms: number) => AbortSignal } }
  ).AbortSignal;
  if (signalCtor && typeof signalCtor.timeout === "function") return signalCtor.timeout(ms);
  const controllerCtor = (globalThis as { AbortController?: new () => AbortController })
    .AbortController;
  if (!controllerCtor) return undefined; // exotic runtime — degrade to no timeout
  const controller = new controllerCtor();
  const timer = setTimeout(() => controller.abort(), ms);
  // Don't let the timer hold a Node process open (no-op in browsers).
  (timer as { unref?: () => void }).unref?.();
  return controller.signal;
}

/**
 * Whether this deployment runs with auth ON — strictly the served runtime
 * config's literal `auth: true` (absent global / wrong type → OFF, the safe
 * default that keeps the local mode untouched).
 */
export function capabilityAuthActive(
  config: unknown = (globalThis as { __GALLEY_CONFIG__?: unknown })
    .__GALLEY_CONFIG__,
): boolean {
  return isAuthEnabled(config);
}

/** Live viewer permissions require both web sign-in and an enforcing relay. */
export function managedSharingActive(
  config: unknown = (globalThis as { __GALLEY_CONFIG__?: unknown })
    .__GALLEY_CONFIG__,
): boolean {
  return capabilityAuthActive(config) &&
    (config as { managedSharing?: unknown }).managedSharing === true;
}

/** User-facing failure copy, keyed off the server's constant error codes. */
const ERROR_NOT_SIGNED_IN =
  "You're not signed in — this deployment requires sign-in before sharing. Sign in and try again.";
const ERROR_CAP =
  "You have too many active shares or agent sessions on this server — stop sharing (or revoke) one and try again.";
const ERROR_GENERIC =
  "The server could not register this share. Try again, or contact the operator if it persists.";
const ERROR_REVOKE =
  "The server couldn’t confirm that sharing stopped. Try again. Existing links may still work.";
const ERROR_LIST =
  "Couldn’t check this project’s share links. Try again before creating a link.";

function isConfirmed(value: unknown): value is { ok: true } {
  return typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === true;
}

function parseHumanShare(value: unknown): HumanShare | null {
  if (!value || typeof value !== "object") return null;
  const { roomId, viewerRoomId } = value as Partial<HumanShare>;
  return isCapabilityRoomId(roomId) && isShareViewerRoomId(viewerRoomId)
    ? { roomId, viewerRoomId }
    : null;
}

function rememberHumanShare(share: HumanShare): void {
  // The server just confirmed the canonical room. Connecting it must not POST
  // again as a legacy share, particularly when another tab created it first.
  tracked.set(share.roomId, { status: "ok" });
  inflight.set(share.roomId, Promise.resolve({ ok: true }));
  emit();
}

export async function createHumanShare(
  roomId: string,
  projectId: string,
  fetchImpl: CapabilityFetch = fetch as unknown as CapabilityFetch,
): Promise<HumanShareResult> {
  try {
    const signal = timeoutSignal(CAPABILITY_FETCH_TIMEOUT_MS);
    const res = await fetchImpl("/auth/capability-rooms", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roomId, kind: "share", projectId, humanShare: true }),
      ...(signal !== undefined ? { signal } : {}),
    });
    if (res.status === 401) return { ok: false, error: ERROR_NOT_SIGNED_IN };
    const body = (await res.json()) as { code?: unknown } | null;
    if (res.status === 410 && body?.code === "project-deleted") {
      return {
        ok: false,
        reason: "deleted",
        error: "This project was deleted from your account. You can still export any local work.",
      };
    }
    if (res.status === 409 && body?.code === "share-changed") {
      return {
        ok: false,
        reason: "changed",
        error: "This project’s links changed on another device. Check the current links before trying again.",
      };
    }
    if (res.status === 409) return { ok: false, error: ERROR_CAP };
    if (!res.ok) return { ok: false, error: ERROR_GENERIC };
    const share = isConfirmed(body) ? parseHumanShare(body) : null;
    if (!share) return { ok: false, error: ERROR_GENERIC };
    rememberHumanShare(share);
    return { ok: true, share };
  } catch {
    return { ok: false, error: ERROR_GENERIC };
  }
}

export async function activeHumanShare(
  projectId: string,
  fetchImpl: CapabilityFetch = fetch as unknown as CapabilityFetch,
): Promise<{ ok: true; share: HumanShare | null } | { ok: false; error: string }> {
  const result = await listHumanShares(projectId, fetchImpl);
  if (!result.ok) return result;
  const share = result.shares[0] ?? null;
  if (share) rememberHumanShare(share);
  return { ok: true, share };
}

async function listHumanShares(
  projectId: string,
  fetchImpl: CapabilityFetch,
): Promise<{ ok: true; shares: HumanShare[] } | { ok: false; error: string }> {
  try {
    const signal = timeoutSignal(CAPABILITY_FETCH_TIMEOUT_MS);
    const res = await fetchImpl(
      `/auth/capability-rooms/shares?projectId=${encodeURIComponent(projectId)}`,
      {
        credentials: "same-origin",
        cache: "no-store",
        ...(signal !== undefined ? { signal } : {}),
      },
    );
    if (res.status === 401) return { ok: false, error: ERROR_NOT_SIGNED_IN };
    if (!res.ok) return { ok: false, error: ERROR_LIST };
    const body = (await res.json()) as { shares?: unknown };
    if (!isConfirmed(body) || !Array.isArray(body.shares))
      return { ok: false, error: ERROR_LIST };
    const shares: HumanShare[] = [];
    for (const value of body.shares) {
      const share = parseHumanShare(value);
      if (!share) return { ok: false, error: ERROR_LIST };
      shares.push(share);
    }
    return { ok: true, shares };
  } catch {
    return { ok: false, error: ERROR_LIST };
  }
}

export async function revokeProjectHumanShares(
  projectId: string,
  {
    deleteProject,
    fetchImpl = fetch as unknown as CapabilityFetch,
  }: { deleteProject: boolean; fetchImpl?: CapabilityFetch },
): Promise<
  | { ok: true; roomIds: string[] }
  | { ok: false; error: string }
> {
  try {
    const signal = timeoutSignal(CAPABILITY_FETCH_TIMEOUT_MS);
    const res = await fetchImpl("/auth/capability-rooms/shares/revoke", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId, deleteProject }),
      ...(signal !== undefined ? { signal } : {}),
    });
    if (res.ok) {
      const body = (await res.json()) as { roomIds?: unknown };
      if (isConfirmed(body) && Array.isArray(body.roomIds) && body.roomIds.every(isCapabilityRoomId)) {
        for (const roomId of body.roomIds) {
          tracked.delete(roomId);
          inflight.delete(roomId);
        }
        emit();
        return { ok: true, roomIds: body.roomIds };
      }
    }
  } catch {
    // Keep local state until the server confirms the project-level operation.
  }
  return { ok: false, error: ERROR_REVOKE };
}

export async function revokeShareRoom(
  roomId: string,
  fetchImpl: CapabilityFetch = fetch as unknown as CapabilityFetch,
  timeoutMs: number = CAPABILITY_FETCH_TIMEOUT_MS,
): Promise<RegisterCapabilityRoomResult> {
  try {
    const signal = timeoutSignal(timeoutMs);
    const res = await fetchImpl(
      `/auth/capability-rooms/${encodeURIComponent(roomId)}/revoke`,
      {
        method: "POST",
        credentials: "same-origin",
        ...(signal !== undefined ? { signal } : {}),
      },
    );
    if (res.ok && isConfirmed(await res.json())) {
      tracked.delete(roomId);
      inflight.delete(roomId);
      emit();
      return { ok: true };
    }
  } catch {
    // Keep the active link and let its owner retry.
  }
  return { ok: false, error: ERROR_REVOKE };
}

/**
 * Register one capability room with the server (cookie-authenticated,
 * same-origin). Resolves `{ok:false, error}` — never throws — with copy the
 * UI can show verbatim. MUST be awaited to SUCCESS before the capability is
 * used (connect / link shown / pairing command shown): the relay refuses
 * unregistered rooms, and a failed registration must never leak a dead link.
 */
export async function registerCapabilityRoom(
  roomId: string,
  kind: CapabilityRoomKind,
  opts: { projectId?: string; fetchImpl?: CapabilityFetch; timeoutMs?: number } = {},
): Promise<RegisterCapabilityRoomResult> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as CapabilityFetch);
  try {
    const signal = timeoutSignal(opts.timeoutMs ?? CAPABILITY_FETCH_TIMEOUT_MS);
    const res = await fetchImpl("/auth/capability-rooms", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        roomId,
        kind,
        ...(opts.projectId !== undefined ? { projectId: opts.projectId } : {}),
      }),
      ...(signal !== undefined ? { signal } : {}),
    });
    let code: string | undefined;
    try {
      const body = (await res.json()) as { code?: string } | null;
      if (res.ok && isConfirmed(body)) return { ok: true };
      code = body?.code;
    } catch {
      // non-JSON failure body — fall through to status mapping
    }
    if (res.status === 401 || code === "unauthenticated")
      return { ok: false, error: ERROR_NOT_SIGNED_IN };
    if (res.status === 409 || code === "cap-exceeded")
      return { ok: false, error: ERROR_CAP };
    return {
      ok: false,
      error: ERROR_GENERIC,
      ...(res.status === 403 ? { reason: "refused" } : {}),
      ...(res.status >= 500 ? { reason: "unreachable" } : {}),
    };
  } catch {
    return { ok: false, error: ERROR_GENERIC, reason: "unreachable" };
  }
}

/**
 * Revoke a capability room, BEST-EFFORT: revocation closes the door server-side
 * (future joins/reconnects), but Agent Access tears down locally regardless of
 * whether this call lands. Human shares await confirmation separately.
 */
export async function revokeCapabilityRoomBestEffort(
  roomId: string,
  fetchImpl: CapabilityFetch = fetch as unknown as CapabilityFetch,
  timeoutMs: number = CAPABILITY_FETCH_TIMEOUT_MS,
): Promise<void> {
  await revokeShareRoom(roomId, fetchImpl, timeoutMs);
}

// ---- The share-registration tracker -----------------------------------------
// One memoized registration per room id, observable by the UI. Only the HOST
// path writes to it (ensureShareRoomRegistered, called from the Share
// upgrade); a joiner's popover sees `null` (untracked) and renders unchanged.

export type ShareRegistrationStatus =
  | { status: "pending" }
  | { status: "ok" }
  | { status: "error"; error: string };

const tracked = new Map<string, ShareRegistrationStatus>();
const inflight = new Map<string, Promise<RegisterCapabilityRoomResult>>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Subscribe to tracker changes (the Share popover re-render hook). */
export function subscribeShareRegistrations(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The tracked registration state for a room, or null when this tab never
 * initiated one (a joiner, or an auth-off run — both render today's UI).
 */
export function peekShareRegistration(
  roomId: string,
): ShareRegistrationStatus | null {
  return tracked.get(roomId) ?? null;
}

/**
 * Idempotently register a SHARE room (the host path). Memoized per room id: the
 * Share upgrade initiates it, the popover may call it again to read the same
 * promise — only ONE network call happens per room (the server is idempotent
 * anyway). With auth OFF this resolves `{ok:true}` immediately and records
 * NOTHING (zero registry calls — the tracker stays empty).
 */
export function ensureShareRoomRegistered(
  roomId: string,
  opts: { projectId?: string; fetchImpl?: CapabilityFetch; timeoutMs?: number } = {},
): Promise<RegisterCapabilityRoomResult> {
  if (!capabilityAuthActive()) return Promise.resolve({ ok: true });
  const existing = inflight.get(roomId);
  if (existing !== undefined) return existing;
  tracked.set(roomId, { status: "pending" });
  emit();
  const promise = registerCapabilityRoom(roomId, "share", opts).then(
    (result) => {
      if (inflight.get(roomId) !== promise) return result;
      tracked.set(
        roomId,
        result.ok ? { status: "ok" } : { status: "error", error: result.error },
      );
      if (!result.ok) inflight.delete(roomId); // a later explicit retry may re-attempt
      emit();
      return result;
    },
  );
  inflight.set(roomId, promise);
  return promise;
}

/**
 * The agent-handoff registration gate (#1 slice 2 security round, M2): the
 * `open_project` handoff must NEVER hand the kernel a room the relay will
 * refuse — under auth the room is only a usable capability once REGISTERED.
 * Rechecks with the server even if the room connected successfully earlier.
 * Failure maps to a static refusal without server detail. The successful
 * authority check can still be reused by the subsequent socket connection.
 */
export async function shareRegistrationHandoffGate(
  roomId: string,
  projectId?: string,
  opts: { fetchImpl?: CapabilityFetch; timeoutMs?: number } = {},
): Promise<{ ok: true } | { ok: false; refused: string }> {
  if (!capabilityAuthActive()) return { ok: true };
  const registration = registerCapabilityRoom(roomId, "share", {
    ...opts,
    ...(projectId !== undefined ? { projectId } : {}),
  });
  inflight.set(roomId, registration);
  const result = await registration;
  if (inflight.get(roomId) === registration) {
    tracked.set(roomId, result.ok ? { status: "ok" } : { status: "error", error: result.error });
    if (!result.ok) inflight.delete(roomId);
    emit();
  }
  if (result.ok) return { ok: true };
  return { ok: false, refused: "the share room could not be registered with the server" };
}

/** Test-only: drop all tracked registrations (module-scope state). */
export function __resetCapabilityRoomsClientForTests(): void {
  tracked.clear();
  inflight.clear();
  listeners.clear();
}
