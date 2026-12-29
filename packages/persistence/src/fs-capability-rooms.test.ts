/**
 * FsCapabilityRoomRegistry (#1 slice 2): the durable per-room JSON registry on
 * the shared data volume. Pins the cross-container property (a record written
 * by one instance reads back from a second instance at the same dir — the
 * web-server→relay path), the traversal-proof filename gate, tombstone
 * round-trips, and the fail-closed handling of garbage files.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FsCapabilityRoomRegistry } from "./fs-capability-rooms.js";
import { FsSessionStore } from "./fs-auth-stores.js";
import type { CapabilityRoomRecord } from "@galley/shared";

const ROOM = "share-0123456789abcdef0123456789abcdef";

function record(
  over: Partial<CapabilityRoomRecord> = {},
): CapabilityRoomRecord {
  return {
    version: 1,
    roomId: ROOM,
    kind: "share",
    createdBy: "user-1",
    createdAtMs: 1000,
    ...over,
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "galley-caprooms-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("FsCapabilityRoomRegistry", () => {
  it("round-trips a record, and a SECOND instance at the same dir reads it (cross-container)", async () => {
    const web = new FsCapabilityRoomRegistry(dir);
    await web.put(record());
    const sync = new FsCapabilityRoomRegistry(dir); // separate instance = the relay container
    expect(await sync.get(ROOM)).toEqual(record());
  });

  it("get() of an absent or invalid id is null — and never touches a path for invalid ids", async () => {
    const reg = new FsCapabilityRoomRegistry(dir);
    expect(await reg.get(ROOM)).toBeNull();
    expect(await reg.get("../../etc/passwd")).toBeNull();
    expect(await reg.get("share-../../../escape00")).toBeNull();
    expect(await reg.get("share-aaaaaaaaaaaaaaaa%2e%2e")).toBeNull();
    expect(await reg.get("not-a-capability")).toBeNull();
  });

  it("put() throws on an invalid roomId (a hostile filename is a caller bug)", async () => {
    const reg = new FsCapabilityRoomRegistry(dir);
    await expect(
      reg.put(record({ roomId: "share-../../../../tmp/evil" })),
    ).rejects.toThrow();
    await expect(reg.put(record({ roomId: "plain-room" }))).rejects.toThrow();
    // Nothing was created on disk.
    await expect(readdir(join(dir, "capability-rooms"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("revoke = put a tombstone; the tombstone survives and lists", async () => {
    const reg = new FsCapabilityRoomRegistry(dir);
    await reg.put(record());
    await reg.put(record({ revokedAtMs: 2000, revokedBy: "user-1" }));
    const back = await reg.get(ROOM);
    expect(back?.revokedAtMs).toBe(2000);
    expect((await reg.list()).map((r) => r.roomId)).toEqual([ROOM]);
  });

  it("create never overwrites an existing record, including a tombstone", async () => {
    const web = new FsCapabilityRoomRegistry(dir);
    const retryingWeb = new FsCapabilityRoomRegistry(dir);
    expect(await web.create(record())).toBe(true);
    await web.put(record({ revokedAtMs: 2000, revokedBy: "user-1" }));
    expect(await retryingWeb.create(record())).toBe(false);
    expect(await retryingWeb.get(ROOM)).toEqual(record({
      revokedAtMs: 2000, revokedBy: "user-1",
    }));
  });

  it("withdraws an invitation when account closure races registration", async () => {
    const sessions = new FsSessionStore(dir);
    const registry = new FsCapabilityRoomRegistry(dir, undefined, async (userId) => {
      await sessions.closeUser(userId, { operationId: "test-closure" });
      return null;
    });
    await expect(registry.create(record())).rejects.toThrow("Account is closed");
    await expect(registry.get(ROOM)).resolves.toBeNull();
  });

  it("chooses one immutable revision across registries and preserves a terminal deletion", async () => {
    const a = new FsCapabilityRoomRegistry(dir);
    const b = new FsCapabilityRoomRegistry(dir);
    const active = {
      kind: "active",
      revision: 1,
      roomId: ROOM,
      viewerRoomId: "view-0123456789abcdef",
    } as const;
    const other = { ...active, roomId: "share-0123456789fortest" };
    const results = await Promise.all([
      a.appendProjectShare("owner", "project", active),
      b.appendProjectShare("owner", "project", other),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await b.readProjectShare("owner", "project")).toEqual(results[0] ? active : other);
    const deleted = { kind: "deleted", revision: 2 } as const;
    expect(await b.appendProjectShare("owner", "project", deleted)).toBe(true);
    expect(await a.appendProjectShare("owner", "project", deleted)).toBe(false);
    expect(await a.appendProjectShare("owner", "project", { ...active, revision: 3 })).toBe(false);
    expect(await new FsCapabilityRoomRegistry(dir).readProjectShare("owner", "project")).toEqual(deleted);
    expect(await a.readProjectShare("another-owner", "project")).toBeNull();
  });

  it("reports an unavailable record without logging its credential path", async () => {
    const registry = new FsCapabilityRoomRegistry(dir);
    await mkdir(join(dir, "capability-rooms", `${ROOM}.json`), { recursive: true });
    await expect(registry.get(ROOM)).rejects.toThrow(/^Capability registry unavailable \(EISDIR\)$/);
  });

  it("names the storage fault that stopped a write, and nothing else about it", async () => {
    await writeFile(join(dir, "capability-rooms"), ""); // a file where the folder belongs
    const failure = await new FsCapabilityRoomRegistry(dir).put(record()).catch((error: Error) => error);
    expect(failure).toMatchObject({ message: "Project sharing registry unavailable (EEXIST)" });
    expect((failure as Error).cause).toBeUndefined();
  });

  it("list() skips malformed files and foreign filenames (they never become records)", async () => {
    const reg = new FsCapabilityRoomRegistry(dir);
    await reg.put(record());
    const sub = join(dir, "capability-rooms");
    await mkdir(sub, { recursive: true });
    await writeFile(join(sub, "share-bbbbbbbbbbbbbbbb.json"), "{ truncated");
    await writeFile(
      join(sub, "share-cccccccccccccccc.json"),
      JSON.stringify([1, 2]),
    );
    await writeFile(join(sub, "README.txt"), "not a record");
    await writeFile(
      join(sub, "evil.json"),
      JSON.stringify(record({ roomId: "evil" })),
    );
    const listed = await reg.list();
    expect(listed.map((r) => r.roomId)).toEqual([ROOM]);
    // And a direct read of the garbage parses to null, not a throw.
    expect(await reg.get("share-bbbbbbbbbbbbbbbb")).toBeNull();
  });

  it("rejects a record whose embedded roomId disagrees with its FILENAME (LOW-2 binding)", async () => {
    const reg = new FsCapabilityRoomRegistry(dir);
    const sub = join(dir, "capability-rooms");
    await mkdir(sub, { recursive: true });
    // A mis-filed (copied/renamed/hostile) payload: the file is named one valid
    // capability id but the record inside claims ANOTHER.
    const misfiled = "share-misfiledname000000000000000000";
    await writeFile(join(sub, `${misfiled}.json`), JSON.stringify(record())); // record.roomId === ROOM
    expect(await reg.get(misfiled)).toBeNull(); // must not authorize the filename id
    expect(await reg.get(ROOM)).toBeNull(); // and must not smuggle the embedded id either
    expect(await reg.list()).toEqual([]); // nor ride into cap counts / GC
  });

  it("list() on a fresh dir is empty; remove() is idempotent and id-gated", async () => {
    const reg = new FsCapabilityRoomRegistry(dir);
    expect(await reg.list()).toEqual([]);
    await reg.remove(ROOM); // absent → no-op
    await reg.put(record());
    await reg.remove("share-../../escape0000"); // invalid → no-op, no throw
    expect((await reg.list()).length).toBe(1);
    await reg.remove(ROOM);
    expect(await reg.list()).toEqual([]);
  });
});
