/**
 * Filesystem adapters for the persistence seams (roadmap #4, ADR-0018 §2).
 *
 * The **zero-infra default** for self-host: projects + the CRDT update log live as
 * plain files under a root directory — no database process, no native deps (just
 * `node:fs`). SQLite remains a clean drop-in behind the SAME seam for deployments
 * that want concurrent querying (a later slice); choosing filesystem first avoids
 * a native build in the offline Docker gate (see engine.md → Field notes on the
 * dependency ritual). These must behave identically to the in-memory impls.
 *
 * Layout under `root/`:
 *   projects/<id>/project.json        { id, name, ownerId }
 *   projects/<id>/members.json        { "<userId>": "<role>" }
 *   crdt/<id>/updates/<seq>.bin       update log (numeric seq); compaction appends
 *                                     the folded state and deletes what it folded
 *   crdt/<id>/snapshot.bin            folded state of earlier releases (optional)
 */
import { randomUUID } from "node:crypto";
import {
  access,
  link,
  mkdir,
  readFile,
  readdir,
  rm,
  rename,
  open,
} from "node:fs/promises";
import { join, dirname, resolve, sep } from "node:path";
import type {
  CrdtStore,
  Project,
  ProjectId,
  ProjectMember,
  ProjectPatch,
  ProjectRole,
  ProjectStore,
  UserId,
} from "@galley/shared";
import { writeAtomic } from "./atomic-write.js";
import { applyProjectPatch } from "./project-patch.js";
import { compactUpdates } from "@galley/collab";
import type { IdGenerator } from "./in-memory.js";
import { KeyedMutex } from "./keyed-mutex.js";
import { FsSessionStore } from "./fs-auth-stores.js";

/**
 * Project ids used as a path segment are UNTRUSTED under `GALLEY_SYNC_AUTH=required`
 * (the attacker-controlled ws room flows in as `projectId`). Validate before any
 * `path.join` / FS access so a value like `"../../etc"` can't escape the root.
 * Same charset as the auth stores' key guard (`fs-auth-stores.ts`); legitimate
 * UUID project ids pass.
 */
const SAFE_KEY = /^[A-Za-z0-9_-]{1,128}$/;

function assertSafeId(id: string): void {
  if (!SAFE_KEY.test(id))
    throw new Error(`illegal project id: ${JSON.stringify(id)}`);
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** Two instances may use the same folder, so many tries mean something is wrong. */
const MAX_TRIES = 20;
/** What a filesystem without hard links answers. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

const exists = (path: string) => access(path).then(() => true, () => false);

/**
 * Give a finished file its name, or fail with EEXIST. Where the filesystem has no
 * hard links it can only look first: two instances that publish the same name at the
 * same moment can then still replace one another's file.
 */
async function publishNew(tmp: string, path: string): Promise<void> {
  try {
    await link(tmp, path);
  } catch (error) {
    if (!NO_HARD_LINKS.has(errorCode(error) ?? "")) throw error;
    if (await exists(path)) throw Object.assign(new Error("name taken"), { code: "EEXIST" });
    await rename(tmp, path);
    return;
  }
  await rm(tmp);
}

const writeJsonAtomic = (path: string, value: unknown): Promise<void> =>
  writeAtomic(path, JSON.stringify(value, null, 2));

export class FsProjectStore implements ProjectStore {
  private static readonly locks = new KeyedMutex();
  private readonly lock = FsProjectStore.locks;
  private async assertOwnerActive(owner: string): Promise<void> {
    if (await new FsSessionStore(this.root).isUserClosed(owner))
      throw new Error("Account is closed");
  }
  constructor(
    private readonly root: string,
    private readonly newId: IdGenerator = () => randomUUID(),
  ) {}

  private dir(id: ProjectId): string {
    assertSafeId(id); // gate EVERY FS path on a validated id (no traversal)
    return join(this.root, "projects", id);
  }

  createProject(input: {
    id?: ProjectId;
    name: string;
    ownerId: UserId;
  }): Promise<Project> {
    const id = input.id ?? this.newId();
    // Serialize per id so a concurrent same-id create can't both pass the
    // existence check, and so members.json is written before any member op races.
    return this.lock.run(id, async () => {
      const dir = this.dir(id);
      await this.assertOwnerActive(input.ownerId);
      if ((await readJson<Project>(join(dir, "project.json"))) !== null) {
        throw new Error(`project ${id} already exists`);
      }
      await mkdir(dir, { recursive: true });
      const project: Project = { id, name: input.name, ownerId: input.ownerId };
      // Membership first, then project.json as the commit marker — so a crash
      // mid-create never leaves a readable project with no owner.
      await writeJsonAtomic(join(dir, "members.json"), {
        [input.ownerId]: "owner",
      });
      await writeJsonAtomic(join(dir, "project.json"), project);
      if (await new FsSessionStore(this.root).isUserClosed(input.ownerId)) {
        await rm(dir, { recursive: true, force: true });
        throw new Error("Account is closed");
      }
      return project;
    });
  }

  async getProject(id: ProjectId): Promise<Project | null> {
    return readJson<Project>(join(this.dir(id), "project.json"));
  }

  updateProject(id: ProjectId, patch: ProjectPatch): Promise<Project> {
    // Serialize per id so a concurrent metadata patch can't lose a write.
    return this.lock.run(id, async () => {
      const existing = await readJson<Project>(
        join(this.dir(id), "project.json"),
      );
      if (existing === null) throw new Error(`unknown project ${id}`);
      if (!existing.ownerGroupId)
        await this.assertOwnerActive(existing.ownerId);
      const next = applyProjectPatch(existing, patch);
      if (!next.ownerGroupId) await this.assertOwnerActive(next.ownerId);
      await writeJsonAtomic(join(this.dir(id), "project.json"), next);
      if (
        (!existing.ownerGroupId || !next.ownerGroupId) &&
        (await new FsSessionStore(this.root).isUserClosed(existing.ownerId))
      ) {
        await writeJsonAtomic(join(this.dir(id), "project.json"), existing);
        throw new Error("Account is closed");
      }
      return next;
    });
  }

  async listProjectsForUser(userId: UserId): Promise<Project[]> {
    let ids: string[];
    try {
      ids = await readdir(join(this.root, "projects"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const out: Project[] = [];
    for (const id of ids.sort()) {
      if (!SAFE_KEY.test(id)) continue; // a stray folder entry such as .DS_Store
      try {
        const roles = await readJson<Record<UserId, ProjectRole>>(
          join(this.dir(id), "members.json"),
        );
        if (roles && Object.hasOwn(roles, userId)) {
          const p = await this.getProject(id);
          if (p) out.push(p);
        }
      } catch (error) {
        // A damaged file costs its own project. A read fault still stops the listing.
        if (!(error instanceof SyntaxError)) throw error;
        // eslint-disable-next-line no-console
        console.warn(`[galley/persistence] skipped damaged project folder ${id}`);
      }
    }
    return out;
  }

  deleteProject(id: ProjectId): Promise<void> {
    return this.lock.run(id, () =>
      rm(this.dir(id), { recursive: true, force: true }),
    );
  }
  /** Recheck ownership and sharing under the same writer lock before retiring content. */
  purgeOwnedProject(
    id: ProjectId,
    ownerId: string,
    allowShared: boolean,
    retire: () => Promise<void>,
  ): Promise<boolean> {
    return this.lock.run(id, async () => {
      const project = await this.getProject(id);
      if (project && (project.ownerId !== ownerId || project.ownerGroupId))
        return false;
      if (
        !allowShared &&
        (await this.listMembers(id)).some((member) => member.userId !== ownerId)
      )
        throw new Error("Shared project requires explicit consent");
      await retire();
      await rm(this.dir(id), { recursive: true, force: true });
      return true;
    });
  }

  private async members(id: ProjectId): Promise<Record<UserId, ProjectRole>> {
    return (
      (await readJson<Record<UserId, ProjectRole>>(
        join(this.dir(id), "members.json"),
      )) ?? {}
    );
  }

  addMember(
    projectId: ProjectId,
    userId: UserId,
    role: ProjectRole,
  ): Promise<void> {
    return this.lock.run(projectId, async () => {
      const project = await this.getProject(projectId);
      if (project === null) throw new Error(`unknown project ${projectId}`);
      if (!project.ownerGroupId) await this.assertOwnerActive(project.ownerId);
      await this.assertOwnerActive(userId);
      const roles = await this.members(projectId);
      const previous = { ...roles };
      roles[userId] = role;
      await writeJsonAtomic(join(this.dir(projectId), "members.json"), roles);
      if (
        (!project.ownerGroupId &&
          (await new FsSessionStore(this.root).isUserClosed(
            project.ownerId,
          ))) ||
        (await new FsSessionStore(this.root).isUserClosed(userId))
      ) {
        await writeJsonAtomic(
          join(this.dir(projectId), "members.json"),
          previous,
        );
        throw new Error("Account is closed");
      }
    });
  }

  removeMember(projectId: ProjectId, userId: UserId): Promise<void> {
    return this.lock.run(projectId, async () => {
      const roles = await this.members(projectId);
      if (!Object.hasOwn(roles, userId)) return; // not an own member — no-op (never an inherited key)
      delete roles[userId];
      await writeJsonAtomic(join(this.dir(projectId), "members.json"), roles);
    });
  }

  async getMembership(
    projectId: ProjectId,
    userId: UserId,
  ): Promise<ProjectRole | null> {
    const roles = await this.members(projectId);
    // OWN-property only: `roles` is parsed JSON, so a userId of `__proto__` /
    // `constructor` / `toString` / `hasOwnProperty` would otherwise resolve to an
    // inherited Object.prototype member (truthy) and forge a membership for ANY
    // project. `Object.hasOwn` (never the shadowable `roles.hasOwnProperty`) gates it.
    return Object.hasOwn(roles, userId) ? (roles[userId] ?? null) : null;
  }

  async listMembers(projectId: ProjectId): Promise<ProjectMember[]> {
    const roles = await this.members(projectId);
    return Object.entries(roles)
      .map(([uid, role]) => ({ projectId, userId: uid, role }))
      .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  }
}

export class FsCrdtStore implements CrdtStore {
  private readonly lock = new KeyedMutex();
  /**
   * The next log number of each room this instance appended to, read and changed
   * only under the room's lock. A guess: another instance may have taken it. An
   * entry is dropped before anything that could leave the folder in another state,
   * so the next append reads the folder again.
   */
  private readonly nextSeq = new Map<ProjectId, number>();
  constructor(private readonly root: string) {}
  private async assertLive(id: ProjectId): Promise<void> {
    assertSafeId(id);
    if (await readJson(join(this.root, "retired-rooms", `${id}.json`)))
      throw new Error("Room is retired");
  }
  retire(projectId: ProjectId): Promise<void> {
    assertSafeId(projectId);
    return this.lock.run(projectId, async () => {
      this.nextSeq.delete(projectId);
      await mkdir(join(this.root, "retired-rooms"), {
        recursive: true,
        mode: 0o700,
      });
      await writeJsonAtomic(
        join(this.root, "retired-rooms", `${projectId}.json`),
        { version: 1, retired: true },
      );
      const rootHandle = await open(this.root, "r");
      try {
        await rootHandle.sync();
      } finally {
        await rootHandle.close();
      }
      await rm(this.dir(projectId), { recursive: true, force: true });
      // A retired room erases optional hosted data even when that feature is now disabled.
      for (const kind of ["crdt", "assets", "history"]) {
        await rm(join(this.root, kind, projectId), {
          recursive: true,
          force: true,
        });
        try {
          const dir = await open(join(this.root, kind), "r");
          try {
            await dir.sync();
          } finally {
            await dir.close();
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    });
  }

  private dir(id: ProjectId): string {
    assertSafeId(id); // gate EVERY FS path on a validated id (no traversal)
    return join(this.root, "crdt", id);
  }
  private updatesDir(id: ProjectId): string {
    return join(this.dir(id), "updates");
  }

  private async syncParents(path: string): Promise<void> {
    const root = resolve(this.root);
    let dir = resolve(dirname(path));
    for (;;) {
      if (dir !== root && !dir.startsWith(root + sep))
        throw new Error("CRDT path outside root");
      const handle = await open(dir, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (dir === root) return;
      const parent = dirname(dir);
      if (parent === dir) throw new Error("CRDT path outside root");
      dir = parent;
    }
  }
  private async atomicBytes(
    path: string,
    bytes: Uint8Array,
    publish: (tmp: string, path: string) => Promise<void> = rename,
  ): Promise<void> {
    const tmp = `${path}.tmp-${randomUUID()}`;
    try {
      const file = await open(tmp, "wx", 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await publish(tmp, path);
      await this.syncParents(path);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  flush(projectId: ProjectId, previouslyFlushed = false): Promise<void> {
    return this.lock.run(projectId, async () => {
      await this.assertLive(projectId);
      // Appends, folded state included, sync the new file and its parent directories
      // before they finish. Only the first barrier needs to audit older writes.
      if (previouslyFlushed) return;
      const dir = this.dir(projectId);
      await mkdir(dir, { recursive: true });
      const updatesDir = this.updatesDir(projectId);
      const seqs = await this.seqs(projectId);
      // Include logs written by older adapters before this stronger barrier existed.
      const paths = [
        join(dir, "snapshot.bin"),
        ...seqs.map((seq) => this.updatePath(projectId, seq)),
      ];
      for (const path of paths) {
        let file;
        try {
          file = await open(path, "r");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        try {
          await file.sync();
        } finally {
          await file.close();
        }
      }
      // All these files share their folders, so one pass over the folders is enough.
      await this.syncParents(
        join(seqs.length > 0 ? updatesDir : dir, "barrier"),
      );
    });
  }

  /** Numeric sequence numbers of the update files, ascending. */
  private async seqs(id: ProjectId): Promise<number[]> {
    let names: string[];
    try {
      names = await readdir(this.updatesDir(id));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    return names
      .filter((n) => n.endsWith(".bin"))
      .map((n) => Number.parseInt(n.slice(0, -4), 10))
      .filter((n) => Number.isInteger(n))
      .sort((a, b) => a - b);
  }

  appendUpdate(projectId: ProjectId, update: Uint8Array): Promise<void> {
    // Copy NOW, before awaiting the mutex — the caller may mutate/reuse its buffer
    // before the queued write runs. `new Uint8Array(update)` copies regardless of
    // whether `update` is a Uint8Array or a (pooled) Buffer.
    const bytes = new Uint8Array(update);
    return this.lock.run(projectId, async () => {
      await this.assertLive(projectId);
      await this.appendUnlocked(projectId, bytes);
    });
  }

  private updatePath(id: ProjectId, seq: number): string {
    // Zero-pad for tidy listings; parsing is numeric so width is cosmetic.
    return join(this.updatesDir(id), `${String(seq).padStart(12, "0")}.bin`);
  }

  private async appendUnlocked(
    projectId: ProjectId,
    bytes: Uint8Array,
  ): Promise<void> {
    await mkdir(this.updatesDir(projectId), { recursive: true });
    for (let tries = 1; ; tries++) {
      const next =
        this.nextSeq.get(projectId) ??
        ((await this.seqs(projectId)).at(-1) ?? -1) + 1;
      // A write that fails may or may not have left its file: look again then.
      this.nextSeq.delete(projectId);
      try {
        await this.atomicBytes(this.updatePath(projectId, next), bytes, publishNew);
      } catch (error) {
        // Another instance took this number. The folder shows what is free now.
        if (errorCode(error) === "EEXIST" && tries < MAX_TRIES) continue;
        throw error;
      }
      // Folding deletes in ascending order. If the file before this one is gone, this
      // number may have been used and freed, and another instance still folding may
      // delete it again. Store the edit once more, after the newest file.
      if (next > 0 && tries < MAX_TRIES && !(await exists(this.updatePath(projectId, next - 1))))
        continue;
      this.nextSeq.set(projectId, next + 1);
      return;
    }
  }

  loadUpdates(projectId: ProjectId): Promise<Uint8Array[]> {
    return this.lock.run(projectId, async () => {
      await this.assertLive(projectId);
      return (await this.loadUnlocked(projectId)).updates;
    });
  }

  /**
   * Append the folded state, then delete exactly the files it holds. Another instance
   * may append or fold meanwhile: nothing it wrote is replaced or deleted unread, and
   * the newest file always stays, so numbers only go up. Folded files that a crash
   * leaves behind are harmless, because applying an update twice changes nothing.
   */
  compact(projectId: ProjectId): Promise<void> {
    return this.lock.run(projectId, async () => {
      await this.assertLive(projectId);
      const { updates, paths } = await this.loadUnlocked(projectId);
      if (updates.length === 0) return;
      this.nextSeq.delete(projectId);
      await this.appendUnlocked(projectId, compactUpdates(updates));
      for (const path of paths) await rm(path, { force: true }); // ascending, see appendUnlocked
    });
  }

  /** What is stored, and the files it came from in log order. Needs the room's lock. */
  private async loadUnlocked(
    projectId: ProjectId,
    tries = 1,
  ): Promise<{ updates: Uint8Array[]; paths: string[] }> {
    const updates: Uint8Array[] = [];
    const paths: string[] = [];
    const snapPath = join(this.dir(projectId), "snapshot.bin");
    const snap = await this.readBin(snapPath);
    if (snap) {
      updates.push(snap);
      paths.push(snapPath);
    }
    const seqs = await this.seqs(projectId);
    // One file per update: read a bounded group at a time, keeping log order.
    for (let i = 0; i < seqs.length; i += 32) {
      const group = seqs.slice(i, i + 32).map((seq) => this.updatePath(projectId, seq));
      const read = await Promise.all(group.map((path) => this.readBin(path)));
      // Another instance folded this file since the listing. Read what replaced it.
      if (read.includes(null) && tries < MAX_TRIES)
        return this.loadUnlocked(projectId, tries + 1);
      read.forEach((bytes, at) => {
        if (!bytes) return;
        updates.push(bytes);
        paths.push(group[at]!);
      });
    }
    return { updates, paths };
  }

  private async readBin(path: string): Promise<Uint8Array | null> {
    try {
      const buf = await readFile(path);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }
}
