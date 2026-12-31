/**
 * Authorize a collaboration sync ws upgrade (roadmap #4 slice 5, ADR-0018 §4):
 * resolve the session from the request cookie, map the room to its project, and
 * check membership via the injected `Authorizer`. Fails closed (no/invalid
 * session, unknown room, non-member → false). Framework-agnostic — the sync
 * server calls this at the upgrade and closes denied connections. Capability rooms
 * (share, control, connector and copy rooms) take no cookie: the relay's own
 * `capabilityRooms.authorize` (`apps/sync/src/server-config.ts`) decides those.
 */
import type { Authorizer, SessionStore } from "@galley/shared";
import { projectIdFromSyncRoom } from "@galley/shared";

/** Read one cookie value from a `Cookie` header, or null. */
export function parseCookie(header: string | undefined | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export interface AuthorizeSyncUpgradeOptions {
  cookieHeader: string | undefined | null;
  room: string;
  sessionStore: SessionStore;
  authorizer: Authorizer;
  nowMs: number;
  /** Cookie name (default matches the auth router's `__Host-galley.sid`). */
  cookieName?: string;
}

export async function authorizeSyncUpgrade(opts: AuthorizeSyncUpgradeOptions): Promise<boolean> {
  const id = parseCookie(opts.cookieHeader, opts.cookieName ?? "__Host-galley.sid");
  if (!id) return false;
  const session = await opts.sessionStore.getValid(id, opts.nowMs);
  if (!session) return false;
  return opts.authorizer.canAccessProject(session.userId, projectIdFromSyncRoom(opts.room));
}
