/**
 * Durable filesystem capability-room registry (#1 slice 2). One JSON file per
 * room under `$GALLEY_DATA_DIR/capability-rooms/<roomId>.json`, on the SAME
 * shared data volume the sync relay mounts — so a registration written by the
 * web-server is visible to the relay's upgrade gate with no extra service
 * (exactly the `FsSessionStore` cross-container pattern).
 *
 * SECURITY: `roomId` is UNTRUSTED everywhere it arrives (a request body, a URL
 * param, a ws room path) and it becomes a FILENAME here. Every entry point
 * validates it with the shared `isRegisteredRoomId` namespace gate (no `.`,
 * `/`, `\`, `%`, NUL; bounded length) BEFORE any path is built — reads of an
 * invalid id resolve null, writes throw. Malformed/garbage files on the volume
 * parse to null/are skipped, so they can never authorize anything.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  readFile,
  rm,
  readdir,
  rename,
  link,
  open,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  isCapabilityRoomId,
  isRegisteredRoomId,
  isShareViewerRoomId,
  type CapabilityRoomRecord,
  type CapabilityRoomStore,
  type ProjectShareRoomBinding,
  type ProjectShareState,
} from "@galley/shared";
import { KeyedMutex } from "./keyed-mutex.js";
import { readMany } from "./read-many.js";
import { FsProjectStore } from "./fs.js";
import { FsSessionStore } from "./fs-auth-stores.js";

const SUBDIR = "capability-rooms";
const PROJECT_SHARES = "project-shares";
const SHARE_BINDINGS = "project-share-rooms";
export class OwnedProjectLimitError extends Error {}

export class FsCapabilityRoomRegistry implements CapabilityRoomStore {
  private static readonly ownerLock = new KeyedMutex();
  private readonly lock = new KeyedMutex();

  constructor(
    private readonly root: string,
    private readonly isUserClosed?: (subject: string) => Promise<boolean>,
    private readonly projectLimit?: (subject: string) => Promise<number | null>,
  ) {}

  private dir(): string {
    return join(this.root, SUBDIR);
  }

  /** ONLY call with an already-validated id (every public method gates first). */
  private file(roomId: string): string {
    return join(this.dir(), `${roomId}.json`);
  }

  async get(roomId: string): Promise<CapabilityRoomRecord | null> {
    if (!isRegisteredRoomId(roomId)) return null; // untrusted → reject before any fs access
    const record = await readRecord(this.file(roomId));
    // Filename↔record binding (security round, LOW): a record whose embedded
    // roomId disagrees with the file it was read from is foreign/corrupt — it
    // must neither authorize the REQUESTED id nor smuggle a different one.
    if (record !== null && record.roomId !== roomId) return null;
    return record;
  }

  async put(record: CapabilityRoomRecord): Promise<void> {
    await this.write(record, false);
  }

  async create(record: CapabilityRoomRecord): Promise<boolean> {
    return this.write(record, true);
  }

  private projectShareDir(userId: string, projectId: string): string {
    const scope = createHash("sha256").update(JSON.stringify([userId, projectId])).digest("hex");
    return join(this.root, PROJECT_SHARES, scope);
  }

  async readProjectShare(userId: string, projectId: string): Promise<ProjectShareState | null> {
    const dir = this.projectShareDir(userId, projectId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw unavailable("Project sharing registry", error);
    }
    let newest = 0;
    for (const name of names) {
      if (!/^[1-9][0-9]*\.json$/.test(name)) continue;
      const revision = Number(name.slice(0, -5));
      if (!Number.isSafeInteger(revision)) throw new Error("Invalid project sharing state");
      newest = Math.max(newest, revision);
    }
    if (newest === 0) return null;
    const state = await readShareAuthority(join(dir, `${newest}.json`));
    if (!validProjectShareState(state) || state.revision !== newest)
      throw new Error("Invalid project sharing state");
    return state;
  }

  async appendProjectShare(userId: string, projectId: string, state: ProjectShareState): Promise<boolean> {
    if (!validProjectShareState(state)) throw new Error("Invalid project sharing state");
    const dir = this.projectShareDir(userId, projectId);
    const file = join(dir, `${state.revision}.json`);
    // A terminal revision is permanent. Duplicated writes may still be used
    // as a durability barrier by a replica that observed the winning entry.
    const current = await this.readProjectShare(userId, projectId);
    if (state.revision <= (current?.revision ?? 0)) {
      await syncShareDirectories(dir, this.root);
      return false;
    }
    if (current?.kind === "deleted" || state.revision !== (current?.revision ?? 0) + 1)
      return false;
    return publishShareAuthority(file, state, this.root);
  }

  async readProjectShareRoom(roomId: string): Promise<ProjectShareRoomBinding | null> {
    if (!isRegisteredRoomId(roomId)) return null;
    const value = await readShareAuthority(join(this.root, SHARE_BINDINGS, `${roomId}.json`));
    if (value === null) return null;
    if (typeof value.userId !== "string" || !value.userId ||
        typeof value.projectId !== "string" || !value.projectId)
      throw new Error("Invalid project sharing room binding");
    return { userId: value.userId, projectId: value.projectId };
  }

  async bindProjectShareRoom(roomId: string, userId: string, projectId: string): Promise<boolean> {
    if (!isRegisteredRoomId(roomId)) throw new Error("Invalid project sharing room");
    const file = join(this.root, SHARE_BINDINGS, `${roomId}.json`);
    if (await publishShareAuthority(file, { userId, projectId }, this.root)) return true;
    const current = await this.readProjectShareRoom(roomId);
    return current?.userId === userId && current.projectId === projectId;
  }

  private write(record: CapabilityRoomRecord, ifMissing: boolean): Promise<boolean> {
    return FsCapabilityRoomRegistry.ownerLock.run(
      record.createdBy,
      async () => {
        if (
          record.revokedAtMs === undefined &&
          (await new FsSessionStore(this.root).isUserClosed(record.createdBy))
        )
          throw new Error("Account is closed");
        if (await this.isUserClosed?.(record.createdBy))
          throw new Error("Account is closed");
        if (!isRegisteredRoomId(record.roomId)) {
          // A write with a hostile id is a caller bug — loud, never a silent file.
          throw new Error("capability-room registry: invalid roomId");
        }
        if (
          this.projectLimit &&
          record.kind === "share" &&
          record.revokedAtMs === undefined
        ) {
          const limit = await this.projectLimit(record.createdBy);
          const ids = new Set(
            (await this.list())
              .filter(
                (r) =>
                  r.kind === "share" &&
                  r.createdBy === record.createdBy &&
                  r.revokedAtMs === undefined,
              )
              .map((r) => r.projectId ?? r.roomId),
          );
          for (const p of await new FsProjectStore(
            this.root,
          ).listProjectsForUser(record.createdBy))
            if (
              p.ownerId === record.createdBy &&
              !p.ownerGroupId &&
              !p.archived
            )
              ids.add(p.id);
          ids.add(record.projectId ?? record.roomId);
          if (limit !== null && ids.size > limit)
            throw new OwnedProjectLimitError("Owned project limit");
        }
        const written = await this.lock.run(record.roomId, () =>
          publishRegistryFile(this.file(record.roomId), record, this.root, ifMissing),
        );
        if (!written) return false;
        if (await this.isUserClosed?.(record.createdBy)) {
          await this.remove(record.roomId);
          throw new Error("Account is closed");
        }
        if (
          record.revokedAtMs === undefined &&
          (await new FsSessionStore(this.root).isUserClosed(record.createdBy))
        ) {
          await this.remove(record.roomId);
          throw new Error("Account is closed");
        }
        return true;
      },
    );
  }

  async list(): Promise<CapabilityRoomRecord[]> {
    let names: string[];
    try {
      names = await readdir(this.dir());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const roomIds = names
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .filter(isRegisteredRoomId); // a foreign file is not a record
    const records = await readMany(roomIds, async (roomId) => {
      const rec = await readRecord(this.file(roomId));
      // Same filename↔record binding as get(): skip mismatched records so a
      // mis-filed payload can't ride into cap counts or the GC sweep.
      return rec !== null && rec.roomId === roomId ? rec : null;
    });
    return records.filter((rec) => rec !== null);
  }

  async remove(roomId: string): Promise<void> {
    if (!isRegisteredRoomId(roomId)) return;
    await this.lock.run(roomId, () => rm(this.file(roomId), { force: true }));
  }
}

function validProjectShareState(state: unknown): state is ProjectShareState {
  if (state === null || typeof state !== "object") return false;
  const value = state as Record<string, unknown>;
  if (typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 1)
    return false;
  if (value.kind === "stopped" || value.kind === "deleted") return true;
  return value.kind === "active" &&
    isCapabilityRoomId(value.roomId) && isShareViewerRoomId(value.viewerRoomId);
}

/**
 * A storage fault, told by its code alone (ENOSPC, EACCES). The original message
 * holds a path with the room id, which is a way in, so it is never attached.
 */
function unavailable(what: string, error: unknown): Error {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return new Error(`${what} unavailable${code ? ` (${code})` : ""}`);
}

/** A missing authority file is expected. An unreadable or invalid one fails closed. */
async function readShareAuthority(file: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid project sharing registry");
    return value as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw unavailable("Project sharing registry", error);
  }
}

async function syncShareDirectories(dir: string, root: string): Promise<void> {
  dir = resolve(dir);
  root = resolve(root);
  for (;;) {
    const handle = await open(dir, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (dir === root) return;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("Project sharing directory outside registry");
    dir = parent;
  }
}

/** Atomically publish a complete, durable file. An existing winner is never replaced. */
const publishShareAuthority = (file: string, value: unknown, root: string): Promise<boolean> =>
  publishRegistryFile(file, value, root, true);

async function publishRegistryFile(file: string, value: unknown, root: string, ifMissing: boolean): Promise<boolean> {
  const dir = dirname(file);
  const tmp = `${file}.tmp-${randomBytes(12).toString("hex")}`;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const handle = await open(tmp, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (ifMissing) {
      try {
        await link(tmp, file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        await syncShareDirectories(dir, root);
        return false;
      }
    } else {
      await rename(tmp, file);
    }
    await syncShareDirectories(dir, root);
    return true;
  } catch (error) {
    throw unavailable("Project sharing registry", error);
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

/** Parse one record file; storage failure and missing/corrupt records have distinct outcomes. */
async function readRecord(path: string): Promise<CapabilityRoomRecord | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw unavailable("Capability registry", error);
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return null;
    return parsed as CapabilityRoomRecord;
  } catch {
    return null; // a truncated/garbage file is NOT a record (and never authorizes)
  }
}
