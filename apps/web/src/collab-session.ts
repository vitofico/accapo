/** Shared boot configuration and injectable storage/transport seams for project sessions. */
import type { WebSocketLike } from "@galley/collab";
import type * as Y from "yjs";
import { joinShareRole, type ShareRole } from "./share.js";
import { openIndexeddbDraftStore } from "./indexeddb-draft-store.js";

export interface CollabConfig {
  enabled: boolean;
  /**
   * Multi-file project mode (`?project=1`, roadmap #2). Default OFF — optional so
   * existing single-file/`?collab=1` config literals are unaffected.
   */
  project?: boolean;
  /** ws URL of the sync server, e.g. `ws://localhost:1234`. */
  syncUrl: string | undefined;
  /** room / document id. */
  room: string | undefined;
  /**
   * The browser UI mode for this boot. Managed viewer invitations are separately
   * enforced by the relay, and legacy role hints cannot change those invites.
   */
  role?: ShareRole;
  /** Pause on an explicit access denial for account-managed human invitations. */
  stopOnPolicyViolation?: boolean;
  /**
   * Set when this session is the signed-in owner's connector room, opened on a
   * device that does not hold the project (ADR-0034). `room` is then a secret
   * with no expiry, so everything this device stores is keyed by this project
   * id instead and the room id stays in memory.
   */
  connectedProjectId?: string;
}

export function readCollabConfig(search: string = window.location.search): CollabConfig {
  const params = new URLSearchParams(search);
  const room = params.get("room") ?? undefined;
  return {
    enabled: params.get("collab") === "1",
    project: params.get("project") === "1",
    syncUrl: params.get("sync") ?? undefined,
    room,
    role: joinShareRole(room, params.get("role")),
  };
}

export interface DraftPersistenceState {
  closed?: "deleted" | "changed";
  coordinationUnavailable?: boolean;
  hydrated: boolean;
  /** Latest local/inbound update observed by this store. */
  revision: number;
  /** Highest revision whose IndexedDB transaction completed. */
  committedRevision: number;
  error: string | null;
}

export interface DraftStore {
  /** Resolves only after stored content has been loaded successfully. */
  whenSynced: Promise<void>;
  /** Optional for legacy injected stores; the browser adapter implements all four. */
  getState?(): DraftPersistenceState;
  subscribe?(listener: () => void): () => void;
  flush?(): Promise<void>;
  retry?(): Promise<void>;
  reconcile?(): Promise<void>;
  /** Detach the persistence provider. Does NOT wipe stored data. */
  destroy(): void;
}

export interface CommittedDraftStore extends DraftStore {
  getState(): DraftPersistenceState;
  subscribe(listener: () => void): () => void;
  flush(): Promise<void>;
  retry(): Promise<void>;
}

export type DraftStoreFactory = (dbName: string, doc: Y.Doc) => DraftStore;

export interface CollabDeps {
  /** Override the local-draft persistence backend (tests inject a fake). */
  draftStore?: DraftStoreFactory;
  /** Override the WebSocket factory (tests inject a fake; default uses the global). */
  socketFactory?: (url: string) => WebSocketLike;
}

/**
 * Reads and writes y-indexeddb's unchanged v1 updates/custom layout. Unlike the
 * upstream provider, this adapter exposes transaction completion and failures.
 */
export function createIndexeddbDraftStore(dbName: string, doc: Y.Doc): CommittedDraftStore {
  return openIndexeddbDraftStore(dbName, doc);
}
