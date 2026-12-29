/**
 * Durable filesystem auth stores (roadmap #4 follow-up, ADR-0018 §3). Sessions +
 * OIDC login-state as JSON files under a root dir — so they survive a restart AND
 * can be shared across containers via a mounted volume (this is what lets
 * `apps/sync` validate a session minted by `apps/web-server`; in-memory stores
 * can't cross processes). node:fs only, no new dep.
 *
 * SECURITY: the id/state key in `getValid`/`consume`/`get` is UNTRUSTED (it comes
 * from a request cookie / callback query). It is used as a filename, so we reject
 * anything that isn't a base64url token (no `.`/`/`/`\`/NUL → no path traversal)
 * BEFORE touching the disk.
 *
 * A session is filed under the SHA-256 of its id, never the id: the id is the
 * cookie, so a listing or a backup of the folder must not be a set of logins.
 */
import { randomBytes, createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  rm,
  readdir,
  rename,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import type {
  OidcLoginState,
  OidcLoginStateStore,
  SessionRecord,
  SessionStore,
} from "@galley/shared";
import { tempSibling, writeAtomic } from "./atomic-write.js";
import { KeyedMutex } from "./keyed-mutex.js";

/** Session/state ids are high-entropy base64url tokens — anything else is rejected. */
const SAFE_KEY = /^[A-Za-z0-9_-]{1,128}$/;

function newToken(): string {
  return randomBytes(32).toString("base64url"); // 256-bit, filesystem-/URL-safe
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const writeJsonAtomic = (path: string, value: unknown): Promise<void> =>
  writeAtomic(path, JSON.stringify(value));

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** One record, or null when the file is missing or does not hold a record. */
async function readRecord<T extends object>(path: string): Promise<T | null> {
  try {
    const value = await readJson<unknown>(path);
    return typeof value === "object" && value !== null ? (value as T) : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * Fail closed on a MALFORMED expiry (#1 slice 2 session re-audit): a record
 * whose `expiresAtMs` is missing, non-numeric, NaN, or INFINITE (JSON `1e999`
 * parses to Infinity, security round M3) would otherwise compare its way past
 * every `nowMs` and stay valid FOREVER. Only a FINITE, still-future number is live.
 */
const isLive = (record: { expiresAtMs: number }, nowMs: number): boolean =>
  Number.isFinite(record.expiresAtMs) && record.expiresAtMs > nowMs;

/** The names in a folder; none when it does not exist yet. */
async function list(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** A write takes moments, so a temporary file this old belongs to nobody. */
const STALE_TEMP_MS = 60 * 60 * 1000;

/** Delete every record that is expired or damaged, and old temporary files. */
async function sweep(dir: string, nowMs: number): Promise<void> {
  for (const name of await list(dir)) {
    const path = join(dir, name);
    if (name.includes(".json.tmp-")) {
      const info = await stat(path).catch(() => null);
      if (info && nowMs - info.mtimeMs > STALE_TEMP_MS)
        await rm(path, { force: true });
    } else if (name.endsWith(".json")) {
      const record = await readRecord<{ expiresAtMs: number }>(path);
      if (!record || !isLive(record, nowMs)) await rm(path, { force: true });
    }
  }
}

export class FsSessionStore implements SessionStore {
  private readonly lock = new KeyedMutex();
  constructor(
    private readonly root: string,
    private readonly newId: () => string = newToken,
    private readonly accountFenceRoot?: string,
  ) {}

  private dir(): string {
    return join(this.root, "sessions");
  }

  private file(id: string): string {
    return join(this.dir(), `${sha256(id)}.json`);
  }

  /**
   * Where earlier versions filed this session: under the id itself. Null for an
   * id that looks like a hash, or the name of a new file would open its session.
   */
  private earlierFile(id: string): string | null {
    return /^[0-9a-f]{64}$/i.test(id) ? null : join(this.dir(), `${id}.json`);
  }

  private async read(id: string): Promise<SessionRecord | null> {
    const path = this.file(id);
    const record = await readRecord<SessionRecord>(path);
    const earlier = this.earlierFile(id);
    if (record || !earlier) return record;
    try {
      await rename(earlier, path);
    } catch (error) {
      // ENOENT: there is none, or another process just moved it. Anything else,
      // such as a read-only volume: the session is still where it was.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        return readRecord<SessionRecord>(earlier);
    }
    return readRecord<SessionRecord>(path);
  }

  async create(
    record: SessionRecord,
  ): Promise<{ id: string; record: SessionRecord }> {
    if (await this.isUserClosed(record.userId))
      throw new Error("Account is closed");
    const id = this.newId();
    await mkdir(this.dir(), { recursive: true, mode: 0o700 });
    await this.lock.run(id, () => writeJsonAtomic(this.file(id), record));
    if (await this.isUserClosed(record.userId)) {
      await this.delete(id);
      throw new Error("Account is closed");
    }
    return { id, record };
  }

  async get(id: string): Promise<SessionRecord | null> {
    if (!SAFE_KEY.test(id)) return null; // untrusted → reject before any fs access
    return this.read(id);
  }

  async getValid(id: string, nowMs: number): Promise<SessionRecord | null> {
    if (!SAFE_KEY.test(id)) return null;
    const rec = await this.read(id);
    if (!rec) return null;
    if (await this.isUserClosed(rec.userId)) {
      await this.delete(id);
      return null;
    }
    if (!isLive(rec, nowMs)) {
      await this.delete(id); // reap on access
      return null;
    }
    return rec;
  }

  async delete(id: string): Promise<void> {
    if (!SAFE_KEY.test(id)) return;
    await this.lock.run(id, async () => {
      const earlier = this.earlierFile(id);
      if (earlier) await rm(earlier, { force: true });
      await rm(this.file(id), { force: true });
    });
  }

  async deleteExpired(nowMs: number): Promise<void> {
    await sweep(this.dir(), nowMs);
  }
  private accountFile(userId: string, root = this.root): string {
    return join(
      root,
      "closed-accounts",
      `${sha256(userId)}.json`,
    );
  }
  async isUserClosed(userId: string): Promise<boolean> {
    return (
      (await this.accountClosure(userId)) !== null ||
      (this.accountFenceRoot !== undefined &&
        (await readJson(this.accountFile(userId, this.accountFenceRoot))) !==
          null)
    );
  }
  async accountClosure(
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    return readJson(this.accountFile(userId));
  }
  async closeUser(
    userId: string,
    record: Record<string, unknown>,
  ): Promise<void> {
    await mkdir(join(this.root, "closed-accounts"), {
      recursive: true,
      mode: 0o700,
    });
    await this.lock.run(
      `account:${sha256(userId)}`,
      async () => {
        const prior = await this.accountClosure(userId);
        if (prior && prior.operationId !== record.operationId)
          throw new Error("Account closure conflict");
        await writeJsonAtomic(this.accountFile(userId), record);
      },
    );
    await this.revokeUser(userId);
  }
  async revokeUser(userId: string): Promise<void> {
    for (const name of await list(this.dir())) {
      if (!name.endsWith(".json")) continue;
      const path = join(this.dir(), name);
      const record = await readRecord<SessionRecord>(path);
      // A damaged file admits nobody; it must not hold back the sessions after it.
      if (!record || record.userId === userId) await rm(path, { force: true });
    }
  }
}

export class FsOidcLoginStateStore implements OidcLoginStateStore {
  constructor(private readonly root: string) {}

  private dir(): string {
    return join(this.root, "login-state");
  }

  private file(state: string): string {
    return join(this.dir(), `${state}.json`);
  }

  async put(state: OidcLoginState): Promise<void> {
    await mkdir(this.dir(), { recursive: true, mode: 0o700 });
    await writeJsonAtomic(this.file(state.state), state);
  }

  async consume(state: string, nowMs: number): Promise<OidcLoginState | null> {
    if (!SAFE_KEY.test(state)) return null; // untrusted callback param
    // ALWAYS burn (even if expired). Moving the file is what claims it: of two
    // simultaneous callbacks, in one process or two, only one can.
    const claimed = tempSibling(this.file(state));
    try {
      await rename(this.file(state), claimed);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      const found = await readRecord<OidcLoginState>(claimed);
      return found && isLive(found, nowMs) ? found : null;
    } finally {
      await rm(claimed, { force: true });
    }
  }

  async deleteExpired(nowMs: number): Promise<void> {
    await sweep(this.dir(), nowMs);
  }
}
