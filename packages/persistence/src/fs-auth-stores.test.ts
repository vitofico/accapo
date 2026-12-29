/**
 * Roadmap #4 follow-up: durable Fs session + login-state stores. Same contracts
 * as the in-memory ones, over real files (survive a "restart"), plus the
 * security-critical guarantee: an untrusted id/state key that isn't a base64url
 * token is rejected BEFORE any filesystem access (no path traversal).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { chmod, mkdtemp, rm, writeFile, mkdir, readdir, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { FsSessionStore, FsOidcLoginStateStore } from "./index.js";
import type { OidcLoginState, SessionRecord } from "@galley/shared";

let root: string;
const rec = (over: Partial<SessionRecord> = {}): SessionRecord => ({
  userId: "oidc:abc",
  createdAtMs: 1_000,
  expiresAtMs: 10_000,
  ...over,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-fsauth-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("FsSessionStore", () => {
  it("persists a session across a 'restart' and enforces expiry on getValid", async () => {
    const { id } = await new FsSessionStore(root).create(rec({ expiresAtMs: 5_000 }));
    const fresh = new FsSessionStore(root); // new instance, same root
    expect(await fresh.getValid(id, 4_999)).toEqual(rec({ expiresAtMs: 5_000 }));
    expect(await fresh.getValid(id, 5_000)).toBeNull(); // expired → reaped
    expect(await fresh.get(id)).toBeNull();
  });

  it("mints distinct, high-entropy, url-safe ids", async () => {
    const s = new FsSessionStore(root);
    const a = await s.create(rec());
    const b = await s.create(rec());
    expect(a.id).not.toBe(b.id);
    expect(a.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.id.length).toBeGreaterThanOrEqual(40);
  });

  it("rejects an unsafe id without touching the filesystem (no traversal)", async () => {
    const s = new FsSessionStore(root);
    // Plant a file outside sessions/ that a traversal id would try to reach.
    await writeFile(join(root, "secret.json"), JSON.stringify(rec()));
    for (const evil of ["../secret", "../../etc/passwd", "a/b", "a.b", "", "x".repeat(200)]) {
      expect(await s.getValid(evil, 0), evil).toBeNull();
      expect(await s.get(evil), evil).toBeNull();
      await s.delete(evil); // must be a no-op, never delete outside
    }
    // The planted file is untouched.
    expect((await readdir(root)).includes("secret.json")).toBe(true);
  });

  const names = () => readdir(join(root, "sessions"));
  const hashed = (id: string) => `${createHash("sha256").update(id).digest("hex")}.json`;
  const plant = async (name: string, body: string) => {
    await mkdir(join(root, "sessions"), { recursive: true });
    await writeFile(join(root, "sessions", name), body);
  };

  it("files a session under a hash, so a listing of the folder is not a set of logins", async () => {
    const s = new FsSessionStore(root);
    const { id } = await s.create(rec());
    expect(await names()).toEqual([hashed(id)]);
    expect((await stat(join(root, "sessions"))).mode & 0o077).toBe(0);
    // What a listing shows must not work as a cookie, in any letter case.
    const shown = hashed(id).slice(0, -5);
    expect(await s.getValid(shown, 1_000)).toBeNull();
    expect(await s.getValid(shown.toUpperCase(), 1_000)).toBeNull();
    expect(await s.getValid(id, 1_000)).toEqual(rec());
    await s.delete(id);
    expect(await names()).toEqual([]);
  });

  it("keeps a session of an earlier version signed in and moves it to its hash", async () => {
    await plant("earlier-session.json", JSON.stringify(rec()));
    // Two requests, as the web server and the relay may send them.
    const both = await Promise.all(
      [new FsSessionStore(root), new FsSessionStore(root)].map((s) => s.getValid("earlier-session", 1_000)),
    );
    expect(both).toEqual([rec(), rec()]);
    expect(await names()).toEqual([hashed("earlier-session")]);
  });

  it.skipIf(process.getuid?.() === 0)("accepts a session of an earlier version from a read-only volume", async () => {
    await plant("earlier.json", JSON.stringify(rec()));
    await chmod(join(root, "sessions"), 0o500);
    try {
      expect(await new FsSessionStore(root).getValid("earlier", 1_000)).toEqual(rec());
    } finally {
      await chmod(join(root, "sessions"), 0o700);
    }
  });

  it("deletes a session of an earlier version at sign-out, at account closure and when it expires", async () => {
    const s = new FsSessionStore(root);
    for (const end of [
      () => s.delete("earlier"),
      () => s.revokeUser("oidc:abc"),
      () => s.deleteExpired(10_000),
    ]) {
      await plant("earlier.json", JSON.stringify(rec()));
      await end();
      expect(await names()).toEqual([]);
    }
  });

  it("closes every session of a user although one file is damaged", async () => {
    const s = new FsSessionStore(root, (() => {
      let n = 0;
      return () => `session-${n++}`;
    })());
    await s.create(rec());
    await s.create(rec());
    const other = await s.create(rec({ userId: "oidc:other" }));
    await plant("0bad.json", "");
    await s.revokeUser("oidc:abc");
    expect(await names()).toEqual([hashed(other.id)]);
    await plant("0bad.json", "");
    expect(await s.getValid("0bad", 1_000)).toBeNull();
    await s.deleteExpired(1_000);
    expect(await names()).toEqual([hashed(other.id)]);
  });

  it("deleteExpired reaps only lapsed sessions", async () => {
    const s = new FsSessionStore(root);
    const a = await s.create(rec({ expiresAtMs: 5_000 }));
    const b = await s.create(rec({ expiresAtMs: 20_000 }));
    await s.deleteExpired(5_000);
    expect(await s.get(a.id)).toBeNull();
    expect(await s.get(b.id)).not.toBeNull();
  });
});

describe("FsOidcLoginStateStore", () => {
  const state = (s: string): OidcLoginState => ({
    state: s,
    codeVerifier: "v",
    nonce: "n",
    returnTo: "/",
    expiresAtMs: 9_999,
  });

  it("consume returns valid state once, then burns it (replay defense), across a restart", async () => {
    await new FsOidcLoginStateStore(root).put(state("abc123"));
    const fresh = new FsOidcLoginStateStore(root);
    expect(await fresh.consume("abc123", 1_000)).toMatchObject({ state: "abc123", codeVerifier: "v" });
    expect(await fresh.consume("abc123", 1_000)).toBeNull(); // burned
  });

  it("burns an expired state too (deletes + null)", async () => {
    const s = new FsOidcLoginStateStore(root);
    await s.put(state("old1"));
    expect(await s.consume("old1", 10_000)).toBeNull(); // expired
    expect(await s.consume("old1", 1_000)).toBeNull(); // and gone
  });

  it("gives a state to one of two simultaneous callbacks", async () => {
    const [a, b] = [new FsOidcLoginStateStore(root), new FsOidcLoginStateStore(root)];
    for (let i = 0; i < 50; i++) {
      await a.put(state("twice"));
      const answers = await Promise.all([a.consume("twice", 1_000), b.consume("twice", 1_000)]);
      expect(answers.filter(Boolean)).toHaveLength(1);
    }
    expect(await readdir(join(root, "login-state"))).toEqual([]);
  });

  it("refuses a state that never expires", async () => {
    await mkdir(join(root, "login-state"));
    const body = JSON.stringify(state("forever")).replace("9999", "1e999");
    await writeFile(join(root, "login-state", "forever.json"), body);
    expect(await new FsOidcLoginStateStore(root).consume("forever", 1_000)).toBeNull();
  });

  it("deleteExpired keeps only attempts that can still finish, and recent temporary files", async () => {
    const s = new FsOidcLoginStateStore(root);
    const now = Date.now();
    const dir = join(root, "login-state");
    await s.deleteExpired(now); // no folder yet
    await s.put({ ...state("live"), expiresAtMs: now + 1_000 });
    await s.put({ ...state("lapsed"), expiresAtMs: now });
    await writeFile(join(dir, "damaged.json"), "{");
    await writeFile(join(dir, "new.json.tmp-1"), "");
    await writeFile(join(dir, "old.json.tmp-2"), "");
    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
    await utimes(join(dir, "old.json.tmp-2"), twoHoursAgo, twoHoursAgo);
    await s.deleteExpired(now);
    expect((await readdir(dir)).sort()).toEqual(["live.json", "new.json.tmp-1"]);
  });

  it("rejects an unsafe state key without touching the filesystem", async () => {
    await mkdir(join(root, "login-state"), { recursive: true });
    await writeFile(join(root, "login-state.json"), "{}");
    const s = new FsOidcLoginStateStore(root);
    expect(await s.consume("../login-state", 1_000)).toBeNull();
    expect(await s.consume("a/b", 1_000)).toBeNull();
  });
});
