/**
 * Browser `ProjectStore` over IndexedDB (roadmap #12.1) — a lightweight project
 * REGISTRY of metadata: which projects this browser knows, their names/owners, and
 * membership. It is NOT the CRDT doc content: each project's doc lives in its own
 * per-project `y-indexeddb` database (`galley-local-project-v1-${room}`, see
 * `createProjectSession`). This registry is a SEPARATE, versioned db
 * (`galley-registry-v1`) so the two never collide.
 *
 * Implements the EXACT `@galley/shared` `ProjectStore` interface (types imported,
 * never edited). Semantics mirror the in-memory reference (`@galley/persistence`):
 * creating a project makes its owner an `owner` member; `getMembership` is null
 * when absent; `listProjectsForUser` returns projects the user owns OR is a member
 * of; `deleteProject` removes the project AND its memberships.
 *
 * TESTABILITY: factored over a tiny async `KeyValueBackend` seam. The unit gate
 * (Node, no real IndexedDB, and `fake-indexeddb` is NOT a dependency) uses the
 * `InMemoryKeyValueBackend`; the browser uses `IndexeddbKeyValueBackend`. No new
 * deps — the IndexedDB backend hand-rolls a small promise wrapper over the
 * built-in `indexedDB` global.
 */
import type {
  Project,
  ProjectId,
  ProjectMember,
  ProjectPatch,
  ProjectRole,
  ProjectStore,
  UserId,
} from "@galley/shared";
import { applyProjectPatch } from "@galley/persistence/project-patch";
import {
  CURRENT_PROJECT_SCHEMA_VERSION,
  migrateRecord,
  type StorageRecord,
} from "./storage-migrations.js";

/** Versioned registry db name — distinct from the per-project CRDT doc dbs. */
export const REGISTRY_DB_NAME = "galley-registry-v1";
/** Object stores inside the registry db. */
export const PROJECTS_STORE = "projects";
export const MEMBERS_STORE = "members";

/** Indexes are additive; schema v2 preserves every existing row and key. */
export interface ObjectStoreSpec {
  name: string;
  keyPath: string;
  indexes?: { name: string; keyPath: string | string[] }[];
}
export const REGISTRY_STORES: ObjectStoreSpec[] = [
  {
    name: PROJECTS_STORE,
    keyPath: "id",
    indexes: [{ name: "ownerId", keyPath: "ownerId" }],
  },
  {
    name: MEMBERS_STORE,
    keyPath: "key",
    indexes: [
      { name: "userProject", keyPath: ["userId", "projectId"] },
      { name: "projectId", keyPath: "projectId" },
    ],
  },
];
interface MemberRow {
  key: string;
  projectId: ProjectId;
  userId: UserId;
  role: ProjectRole;
}
function memberKey(projectId: ProjectId, userId: UserId): string {
  return `${projectId}\u0000${userId}`;
}

export interface RowQuery {
  index: string;
  keyPath: string | string[];
  lower?: IDBValidKey;
  upper?: IDBValidKey;
  lowerOpen?: boolean;
  upperOpen?: boolean;
  limit?: number;
  direction?: "next" | "prev";
}
export interface KeyValueScope {
  get<T>(store: string, key: string): Promise<T | null>;
  put(store: string, key: string, value: unknown): Promise<void>;
  getAll<T>(store: string): Promise<T[]>;
  query<T>(store: string, query: RowQuery): Promise<T[]>;
  delete(store: string, key: string | IDBKeyRange): Promise<void>;
}
export interface KeyValueBackend extends KeyValueScope {
  /** Only await scope operations inside body: unrelated async work closes IDB transactions. */
  transaction<T>(
    stores: string[],
    mode: IDBTransactionMode,
    body: (scope: KeyValueScope) => Promise<T>,
  ): Promise<T>;
}
export interface StoragePage<T, C> {
  items: T[];
  nextCursor: C | null;
}
export function pageSize(limit = 50): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500)
    throw new Error("Page size must be between 1 and 500");
  return limit;
}

function compareKeys(a: IDBValidKey, b: IDBValidKey): number {
  const rank = (v: IDBValidKey) =>
    Array.isArray(v)
      ? 5
      : typeof v === "number"
        ? 1
        : v instanceof Date
          ? 2
          : typeof v === "string"
            ? 3
            : 4;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const n = compareKeys(a[i]!, b[i]!);
      if (n) return n;
    }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
/** Serializable, rollback-capable reference backend used by the unit gate. */
export class InMemoryKeyValueBackend implements KeyValueBackend {
  private stores = new Map<string, Map<string, unknown>>();
  private pending: Promise<unknown> = Promise.resolve();
  transaction<T>(
    _stores: string[],
    _mode: IDBTransactionMode,
    body: (scope: KeyValueScope) => Promise<T>,
  ): Promise<T> {
    const run = this.pending.then(async () => {
      const snapshot = new Map(
        [...this.stores].map(([name, rows]) => [name, new Map(rows)]),
      );
      const bucket = (store: string) => {
        let rows = snapshot.get(store);
        if (!rows) {
          rows = new Map();
          snapshot.set(store, rows);
        }
        return rows;
      };
      const scope: KeyValueScope = {
        get: async <R>(s: string, k: string) =>
          clone((bucket(s).get(k) as R | undefined) ?? null),
        put: async (s, k, v) => {
          bucket(s).set(k, clone(v));
        },
        getAll: async <R>(s: string) =>
          [...bucket(s).values()].map((v) => clone(v) as R),
        delete: async (s, k) => {
          if (typeof k === "string") bucket(s).delete(k);
          else
            for (const key of bucket(s).keys())
              if (k.includes(key)) bucket(s).delete(key);
        },
        query: async <R>(s: string, q: RowQuery) => {
          const key = (v: unknown): IDBValidKey => {
            const row = v as Record<string, IDBValidKey>;
            return Array.isArray(q.keyPath)
              ? q.keyPath.map((p) => row[p]!)
              : row[q.keyPath]!;
          };
          return [...bucket(s).values()]
            .filter((v) => {
              const k = key(v);
              return (
                (q.lower === undefined ||
                  compareKeys(k, q.lower) > (q.lowerOpen ? 0 : -1)) &&
                (q.upper === undefined ||
                  compareKeys(k, q.upper) < (q.upperOpen ? 0 : 1))
              );
            })
            .sort(
              (a, b) =>
                compareKeys(key(a), key(b)) * (q.direction === "prev" ? -1 : 1),
            )
            .slice(0, q.limit)
            .map((v) => clone(v) as R);
        },
      };
      const result = await body(scope);
      this.stores = snapshot;
      return result;
    });
    this.pending = run.catch(() => {});
    return run;
  }
  get<T>(s: string, k: string): Promise<T | null> {
    return this.transaction([s], "readonly", (tx) => tx.get<T>(s, k));
  }
  put(s: string, k: string, v: unknown): Promise<void> {
    return this.transaction([s], "readwrite", (tx) => tx.put(s, k, v));
  }
  getAll<T>(s: string): Promise<T[]> {
    return this.transaction([s], "readonly", (tx) => tx.getAll<T>(s));
  }
  query<T>(s: string, q: RowQuery): Promise<T[]> {
    return this.transaction([s], "readonly", (tx) => tx.query<T>(s, q));
  }
  delete(s: string, k: string | IDBKeyRange): Promise<void> {
    return this.transaction([s], "readwrite", (tx) => tx.delete(s, k));
  }
}
function clone<T>(v: T): T {
  return v === undefined || v === null
    ? v
    : (JSON.parse(JSON.stringify(v)) as T);
}

export class IndexeddbKeyValueBackend implements KeyValueBackend {
  private dbPromise: Promise<IDBDatabase> | undefined;
  constructor(
    private readonly dbName = REGISTRY_DB_NAME,
    private readonly factory: IDBFactory = globalThis.indexedDB,
    private readonly stores: ObjectStoreSpec[] = REGISTRY_STORES,
  ) {}
  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      const p = new Promise<IDBDatabase>((resolve, reject) => {
        const req = this.factory.open(this.dbName, 2);
        // Pre-v2 tabs do not close their handles on versionchange. A blocked
        // open cannot be cancelled, so also retire any late success.
        let abandoned = false;
        const blocked = () => {
          abandoned = true;
          clearTimeout(deadline);
          reject(new Error("Local storage is busy. Close other Accapo tabs and retry."));
        };
        const deadline = setTimeout(blocked, 15_000);
        req.onblocked = blocked;
        req.onupgradeneeded = () => {
          if (abandoned) { req.transaction?.abort(); return; }
          const db = req.result;
          for (const spec of this.stores) {
            const store = db.objectStoreNames.contains(spec.name)
              ? req.transaction!.objectStore(spec.name)
              : db.createObjectStore(spec.name, { keyPath: spec.keyPath });
            for (const index of spec.indexes ?? []) {
              if (!store.indexNames.contains(index.name))
                store.createIndex(index.name, index.keyPath);
            }
          }
        };
        req.onsuccess = () => {
          clearTimeout(deadline);
          const db = req.result;
          if (abandoned) { db.close(); return; }
          db.onversionchange = () => {
            db.close();
            this.dbPromise = undefined;
          };
          // The browser closed the connection (storage pressure, cleared site
          // data): open a new one on the next call.
          db.onclose = () => { this.dbPromise = undefined; };
          resolve(db);
        };
        req.onerror = () => {
          clearTimeout(deadline);
          reject(req.error ?? new Error("indexedDB open failed"));
        };
      });
      this.dbPromise = p;
      void p.catch(() => {
        if (this.dbPromise === p) this.dbPromise = undefined;
      });
    }
    return this.dbPromise;
  }
  async transaction<T>(
    stores: string[],
    mode: IDBTransactionMode,
    body: (scope: KeyValueScope) => Promise<T>,
  ): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result: T;
      let bodyDone = false;
      let failure: unknown;
      tx.oncomplete = () =>
        bodyDone
          ? resolve(result)
          : reject(
              new Error("IndexedDB transaction completed before its body"),
            );
      tx.onabort = () =>
        reject(
          failure ?? tx.error ?? new Error("indexedDB transaction aborted"),
        );
      tx.onerror = () => {
        /* onabort reports the durable outcome. */
      };
      const request = <R>(r: IDBRequest<R>): Promise<R> =>
        new Promise((ok, fail) => {
          r.onsuccess = () => ok(r.result);
          r.onerror = () =>
            fail(r.error ?? new Error("indexedDB request failed"));
        });
      const scope: KeyValueScope = {
        get: async <R>(s: string, k: string) =>
          ((await request(tx.objectStore(s).get(k))) as R | undefined) ?? null,
        put: async (s, _k, v) => {
          await request(tx.objectStore(s).put(v));
        },
        getAll: <R>(s: string) =>
          request(tx.objectStore(s).getAll()) as Promise<R[]>,
        delete: async (s, k) => {
          await request(tx.objectStore(s).delete(k));
        },
        query: <R>(s: string, q: RowQuery) =>
          new Promise<R[]>((ok, fail) => {
            const range =
              q.lower !== undefined && q.upper !== undefined
                ? IDBKeyRange.bound(q.lower, q.upper, q.lowerOpen, q.upperOpen)
                : q.lower !== undefined
                  ? IDBKeyRange.lowerBound(q.lower, q.lowerOpen)
                  : q.upper !== undefined
                    ? IDBKeyRange.upperBound(q.upper, q.upperOpen)
                    : undefined;
            const r = tx
              .objectStore(s)
              .index(q.index)
              .openCursor(range, q.direction);
            const rows: R[] = [];
            r.onerror = () =>
              fail(r.error ?? new Error("indexedDB cursor failed"));
            r.onsuccess = () => {
              const cursor = r.result;
              if (!cursor) {
                ok(rows);
                return;
              }
              rows.push(cursor.value as R);
              if (q.limit !== undefined && rows.length >= q.limit) ok(rows);
              else cursor.continue();
            };
          }),
      };
      void (async () => {
        try {
          result = await body(scope);
          bodyDone = true;
        } catch (error) {
          failure = error;
          try {
            tx.abort();
          } catch {
            reject(error);
          }
        }
      })();
    });
  }
  get<T>(s: string, k: string): Promise<T | null> {
    return this.transaction([s], "readonly", (tx) => tx.get<T>(s, k));
  }
  put(s: string, k: string, v: unknown): Promise<void> {
    return this.transaction([s], "readwrite", (tx) => tx.put(s, k, v));
  }
  getAll<T>(s: string): Promise<T[]> {
    return this.transaction([s], "readonly", (tx) => tx.getAll<T>(s));
  }
  query<T>(s: string, q: RowQuery): Promise<T[]> {
    return this.transaction([s], "readonly", (tx) => tx.query<T>(s, q));
  }
  delete(s: string, k: string | IDBKeyRange): Promise<void> {
    return this.transaction([s], "readwrite", (tx) => tx.delete(s, k));
  }
}

export class UnsupportedProjectSchemaError extends Error {
  constructor(readonly projectId: string) {
    super(
      "This project was saved by a newer app. Update the app to edit it; reading and export are still available.",
    );
    this.name = "UnsupportedProjectSchemaError";
  }
}

/**
 * A STORED project row: the public `Project` plus the internal `schemaVersion`
 * stamp (roadmap #23.4). The stamp lives only on the persisted row and the read
 * path strips it before returning, so the public `Project` shape — and every
 * caller and existing test — is byte-for-byte unchanged.
 */
type ProjectRow = Project & StorageRecord;

/** Stamp the current schema version onto a project before it is written. */
function stampProject(project: Project): ProjectRow {
  return { ...project, schemaVersion: CURRENT_PROJECT_SCHEMA_VERSION };
}

/** Project a stored row back to the public `Project` shape (drop `schemaVersion`). */
function stripProject(row: ProjectRow): Project {
  const { schemaVersion: _omit, ...project } = row;
  return project as Project;
}

/** Default id generator: a `proj-${uuid}` minted like the local profile token. */
function defaultNewId(): string {
  const c: { randomUUID?: () => string } | undefined =
    typeof globalThis !== "undefined"
      ? (globalThis.crypto as { randomUUID?: () => string } | undefined)
      : undefined;
  const token =
    c && typeof c.randomUUID === "function"
      ? c.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `proj-${token}`;
}

export interface IdbProjectStoreOptions {
  /** Storage backend (default: IndexedDB over the registry db). */
  backend?: KeyValueBackend;
  /** Id generator for `createProject` with no explicit id (default: uuid-ish). */
  newId?: () => string;
}

/**
 * `ProjectStore` over a `KeyValueBackend`. Projects live in the `projects` store
 * keyed by id; memberships live in the `members` store keyed by `projectId\0userId`.
 */
export class IdbProjectStore implements ProjectStore {
  private readonly backend: KeyValueBackend;
  private readonly newId: () => string;

  constructor(options: IdbProjectStoreOptions = {}) {
    this.backend = options.backend ?? new IndexeddbKeyValueBackend();
    this.newId = options.newId ?? defaultNewId;
  }

  async createProject(input: {
    id?: ProjectId;
    name: string;
    ownerId: UserId;
  }): Promise<Project> {
    const id = input.id ?? this.newId();
    return this.backend.transaction(
      [PROJECTS_STORE, MEMBERS_STORE],
      "readwrite",
      async (tx) => {
        if (await tx.get(PROJECTS_STORE, id))
          throw new Error(`project ${id} already exists`);
        const project: Project = {
          id,
          name: input.name,
          ownerId: input.ownerId,
        };
        await tx.put(PROJECTS_STORE, id, stampProject(project));
        await this.writeMember(id, input.ownerId, "owner", tx);
        return project;
      },
    );
  }

  async getProject(id: ProjectId): Promise<Project | null> {
    return this.readProject(id);
  }

  async updateProject(id: ProjectId, patch: ProjectPatch): Promise<Project> {
    return this.backend.transaction(
      [PROJECTS_STORE],
      "readwrite",
      async (tx) => {
        const stored = await tx.get<ProjectRow>(PROJECTS_STORE, id);
        if (stored === null) throw new Error(`unknown project ${id}`);
        const migrated = migrateRecord(stored);
        if (migrated.unsupported) throw new UnsupportedProjectSchemaError(id);
        const next = applyProjectPatch(stripProject(migrated.record), patch);
        await tx.put(PROJECTS_STORE, id, stampProject(next));
        return next;
      },
    );
  }

  /** Other locally owned projects still in this browser's registry. */
  async recoverableProjects(userId: UserId): Promise<Project[]> {
    const visible = new Set(
      (await this.listProjectsForUser(userId)).map((p) => p.id),
    );
    const rows = await this.backend.query<ProjectRow>(PROJECTS_STORE, {
      index: "ownerId",
      keyPath: "ownerId",
      lower: "local-",
      upper: "local.",
      upperOpen: true,
    });
    return rows
      .filter((p) => p.ownerId.startsWith("local-") && !visible.has(p.id))
      .map((p) => stripProject(p as ProjectRow));
  }

  async listProjectsForUser(userId: UserId): Promise<Project[]> {
    const out: Project[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.listProjectsForUserPage(userId, {
        ...(cursor ? { after: cursor } : {}),
      });
      out.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return out;
  }

  /** Project-id cursor, ordered independently of mutable names/timestamps. */
  async listProjectsForUserPage(
    userId: UserId,
    options: { after?: string; limit?: number } = {},
  ): Promise<StoragePage<Project, string>> {
    const limit = pageSize(options.limit);
    return this.backend.transaction(
      [PROJECTS_STORE, MEMBERS_STORE],
      "readwrite",
      async (tx) => {
        const rows = await tx.query<MemberRow>(MEMBERS_STORE, {
          index: "userProject",
          keyPath: ["userId", "projectId"],
          lower: [userId, options.after ?? ""],
          upper: [userId, []],
          lowerOpen: options.after !== undefined,
          limit: limit + 1,
        });
        const items: Project[] = [];
        for (const row of rows.slice(0, limit)) {
          const project = await this.readProject(row.projectId, tx);
          if (project) items.push(project);
        }
        return {
          items,
          nextCursor: rows.length > limit ? rows[limit - 1]!.projectId : null,
        };
      },
    );
  }

  /**
   * Read a project row through the schema-migration seam (roadmap #23.4): fetch
   * the stored row, migrate it forward to the current schema version, lazily
   * persist the migrated row back when it changed (so the migration is durable),
   * then strip the internal `schemaVersion` and return the public `Project`.
   *
   * A row NEWER than this build (`unsupported`) is returned untouched and is NOT
   * rewritten — it is never silently downgraded; the migrated/stripped shape is
   * still returned so the registry stays usable.
   */
  private async readProject(
    id: ProjectId,
    scope?: KeyValueScope,
  ): Promise<Project | null> {
    if (!scope)
      return this.backend.transaction([PROJECTS_STORE], "readwrite", (tx) =>
        this.readProject(id, tx),
      );
    const stored = await scope.get<ProjectRow>(PROJECTS_STORE, id);
    if (stored === null) return null;
    const { record, changed } = migrateRecord<ProjectRow>(stored);
    if (changed) await scope.put(PROJECTS_STORE, id, record);
    return stripProject(record);
  }

  async deleteProject(id: ProjectId): Promise<void> {
    await this.backend.transaction(
      [PROJECTS_STORE, MEMBERS_STORE],
      "readwrite",
      async (tx) => {
        const stored = await tx.get<ProjectRow>(PROJECTS_STORE, id);
        if (stored && migrateRecord(stored).unsupported)
          throw new UnsupportedProjectSchemaError(id);
        await tx.delete(PROJECTS_STORE, id);
        const rows = await tx.query<MemberRow>(MEMBERS_STORE, {
          index: "projectId",
          keyPath: "projectId",
          lower: id,
          upper: id,
        });
        for (const row of rows) await tx.delete(MEMBERS_STORE, row.key);
      },
    );
  }

  async addMember(
    projectId: ProjectId,
    userId: UserId,
    role: ProjectRole,
  ): Promise<void> {
    await this.backend.transaction(
      [PROJECTS_STORE, MEMBERS_STORE],
      "readwrite",
      async (tx) => {
        const stored = await tx.get<ProjectRow>(PROJECTS_STORE, projectId);
        if (!stored) throw new Error(`unknown project ${projectId}`);
        if (migrateRecord(stored).unsupported)
          throw new UnsupportedProjectSchemaError(projectId);
        await this.writeMember(projectId, userId, role, tx);
      },
    );
  }

  async removeMember(projectId: ProjectId, userId: UserId): Promise<void> {
    await this.backend.transaction(
      [PROJECTS_STORE, MEMBERS_STORE],
      "readwrite",
      async (tx) => {
        const stored = await tx.get<ProjectRow>(PROJECTS_STORE, projectId);
        if (stored && migrateRecord(stored).unsupported)
          throw new UnsupportedProjectSchemaError(projectId);
        await tx.delete(MEMBERS_STORE, memberKey(projectId, userId));
      },
    );
  }

  async getMembership(
    projectId: ProjectId,
    userId: UserId,
  ): Promise<ProjectRole | null> {
    const row = await this.backend.get<MemberRow>(
      MEMBERS_STORE,
      memberKey(projectId, userId),
    );
    return row ? row.role : null;
  }

  async listMembers(projectId: ProjectId): Promise<ProjectMember[]> {
    const rows = await this.backend.query<MemberRow>(MEMBERS_STORE, {
      index: "projectId",
      keyPath: "projectId",
      lower: projectId,
      upper: projectId,
    });
    return rows
      .filter((r) => r.projectId === projectId)
      .map((r) => ({ projectId: r.projectId, userId: r.userId, role: r.role }))
      .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  }

  private async writeMember(
    projectId: ProjectId,
    userId: UserId,
    role: ProjectRole,
    tx: KeyValueScope = this.backend,
  ): Promise<void> {
    const row: MemberRow = {
      key: memberKey(projectId, userId),
      projectId,
      userId,
      role,
    };
    await tx.put(MEMBERS_STORE, row.key, row);
  }
}
