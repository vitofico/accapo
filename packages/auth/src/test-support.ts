/** In-memory auth fixtures with injectable IDs for deterministic tests. */
import type {
  CapabilityRoomRecord,
  CapabilityRoomStore,
  OidcLoginState,
  OidcLoginStateStore,
  ProjectShareRoomBinding,
  ProjectShareState,
  SessionRecord,
  SessionStore,
} from "@galley/shared";
import { isRegisteredRoomId } from "@galley/shared";
import { randomToken } from "./oidc-core.js";

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();
  constructor(private readonly newId: () => string = () => randomToken()) {}

  async create(record: SessionRecord): Promise<{ id: string; record: SessionRecord }> {
    // Always a fresh id (no fixation): callers mint a new session per login.
    const id = this.newId();
    this.sessions.set(id, record);
    return { id, record };
  }

  async get(id: string): Promise<SessionRecord | null> {
    return this.sessions.get(id) ?? null;
  }

  async getValid(id: string, nowMs: number): Promise<SessionRecord | null> {
    const rec = this.sessions.get(id);
    if (!rec) return null;
    if (rec.expiresAtMs <= nowMs) {
      this.sessions.delete(id); // reap on access
      return null;
    }
    return rec;
  }

  async delete(id: string): Promise<void> {
    this.sessions.delete(id);
  }

  async deleteExpired(nowMs: number): Promise<void> {
    for (const [id, rec] of this.sessions) {
      if (rec.expiresAtMs <= nowMs) this.sessions.delete(id);
    }
  }
}

export class InMemoryOidcLoginStateStore implements OidcLoginStateStore {
  private readonly states = new Map<string, OidcLoginState>();

  async put(state: OidcLoginState): Promise<void> {
    this.states.set(state.state, state);
  }

  /** One-time: ALWAYS deletes (so a `state` — even an expired one — can't be replayed). */
  async consume(state: string, nowMs: number): Promise<OidcLoginState | null> {
    const found = this.states.get(state) ?? null;
    this.states.delete(state);
    if (!found || found.expiresAtMs <= nowMs) return null;
    return found;
  }

  async deleteExpired(nowMs: number): Promise<void> {
    for (const [state, found] of this.states)
      if (found.expiresAtMs <= nowMs) this.states.delete(state);
  }
}

/** Share one backing state to model independent registry clients in policy tests. */
export class InMemoryCapabilityRoomStore implements CapabilityRoomStore {
  constructor(readonly state = {
    rooms: new Map<string, CapabilityRoomRecord>(),
    projects: new Map<string, ProjectShareState>(),
    bindings: new Map<string, ProjectShareRoomBinding>(),
  }) {}

  get map(): Map<string, CapabilityRoomRecord> { return this.state.rooms; }

  async get(roomId: string): Promise<CapabilityRoomRecord | null> {
    return isRegisteredRoomId(roomId) ? this.map.get(roomId) ?? null : null;
  }

  async put(record: CapabilityRoomRecord): Promise<void> {
    if (!isRegisteredRoomId(record.roomId)) throw new Error("Invalid room ID");
    this.map.set(record.roomId, record);
  }

  async list(): Promise<CapabilityRoomRecord[]> {
    return [...this.map.values()];
  }

  async remove(roomId: string): Promise<void> {
    this.map.delete(roomId);
  }

  async readProjectShare(userId: string, projectId: string): Promise<ProjectShareState | null> {
    return this.state.projects.get(JSON.stringify([userId, projectId])) ?? null;
  }

  async appendProjectShare(userId: string, projectId: string, state: ProjectShareState): Promise<boolean> {
    const key = JSON.stringify([userId, projectId]);
    const current = this.state.projects.get(key);
    if ((current?.revision ?? 0) + 1 !== state.revision || current?.kind === "deleted")
      return false;
    this.state.projects.set(key, state);
    return true;
  }

  async bindProjectShareRoom(roomId: string, userId: string, projectId: string): Promise<boolean> {
    const bound = this.state.bindings.get(roomId);
    if (bound) return bound.userId === userId && bound.projectId === projectId;
    this.state.bindings.set(roomId, { userId, projectId });
    return true;
  }

  async readProjectShareRoom(roomId: string): Promise<ProjectShareRoomBinding | null> {
    return this.state.bindings.get(roomId) ?? null;
  }
}
