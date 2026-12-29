import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { CollabDocument, compactUpdates, restoreDoc } from "@galley/collab";
import { writeAtomic } from "./atomic-write.js";
import { FsConnectorCheckpoints } from "./fs-connector-activity.js";
import { FsCrdtStore } from "./fs.js";
import { FsConnectorTokenStore } from "./fs-connector-tokens.js";
import { FsGroupStore } from "./fs-groups.js";

/** What the stores asked the disk to do, in order. */
const steps: string[] = [];
/** How often a folder was listed, and which sync fails if any does. */
let listings = 0;
let failSync: ((path: string) => boolean) | undefined;
let hardLinks = true;
/** Runs once, just before a file gets its name or a log file is read. */
let beforeLink: (() => Promise<unknown>) | undefined;
let beforeRead: (() => Promise<unknown>) | undefined;
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const sync = handle.sync.bind(handle);
      const path = String(args[0]);
      const kind = /\.tmp-|\.bin$/.test(path) ? "file" : "folder";
      handle.sync = async () => {
        steps.push(`sync ${kind}`);
        if (failSync?.(path)) throw new Error("sync failed");
        await sync();
      };
      return handle;
    },
    rename: async (from: string, to: string) => {
      steps.push("rename");
      await real.rename(from, to);
    },
    link: async (from: string, to: string) => {
      steps.push("link");
      const meanwhile = beforeLink;
      beforeLink = undefined;
      await meanwhile?.();
      if (!hardLinks) throw Object.assign(new Error("no hard links"), { code: "EPERM" });
      await real.link(from, to);
    },
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      if (String(args[0]).endsWith("0.bin")) {
        const meanwhile = beforeRead;
        beforeRead = undefined;
        await meanwhile?.();
      }
      return real.readFile(...args);
    },
    readdir: (...args: Parameters<typeof real.readdir>) => {
      listings++;
      return real.readdir(...args);
    },
  };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-atomic-"));
  steps.length = 0;
  listings = 0;
  failSync = undefined;
  hardLinks = true;
  beforeLink = beforeRead = undefined;
});
afterEach(() => rm(root, { recursive: true, force: true }));

const durable = ["sync file", "rename", "sync folder"];
const HASH = "a".repeat(64);

it.each([
  [
    "a group",
    2, // members.json, then group.json
    () => new FsGroupStore(root, () => "lab").createGroup("Lab", "alice"),
    "groups/lab",
  ],
  [
    "an access token",
    1,
    () =>
      new FsConnectorTokenStore(root).put({
        version: 1,
        tokenId: "a".repeat(16),
        hash: HASH,
        createdBy: "alice",
        name: "Chat",
        createdAtMs: 1,
        expiresAtMs: 2,
      }),
    "connector-tokens",
  ],
  [
    "a checkpoint",
    1,
    () => new FsConnectorCheckpoints(root).save("room", new Uint8Array([1])),
    "checkpoints/room",
  ],
])("stores %s durably and readable by its owner alone", async (_, writes, store, folder) => {
  await store();
  expect(steps).toEqual(Array.from({ length: writes }, () => durable).flat());
  const names = await readdir(join(root, folder));
  expect(names).toHaveLength(writes);
  for (const name of names)
    expect((await stat(join(root, folder, name))).mode & 0o777).toBe(0o600);
});

it("leaves no temporary file behind when the write cannot be completed", async () => {
  const path = join(root, "taken");
  await mkdir(path);
  await writeFile(join(path, "file"), ""); // a folder with content cannot be replaced
  await expect(writeAtomic(path, "{}")).rejects.toThrow();
  expect(await readdir(root)).toEqual([basename(path)]);
});

const log = () => readdir(join(root, "crdt/room/updates"));
async function typedRoom() {
  const store = new FsCrdtStore(root);
  const doc = new CollabDocument("");
  let last = new Uint8Array();
  doc.doc.on("update", (bytes: Uint8Array) => (last = new Uint8Array(bytes)));
  const text = {
    edit(value: string) {
      doc.transact((t) => t.insert(t.length, value), { kind: "human", userId: "alice" });
      return last;
    },
    read: (updates: Uint8Array[]) =>
      new CollabDocument("", restoreDoc(updates)).getSource(),
  };
  for (const value of ["a", "b"]) await store.appendUpdate("room", text.edit(value));
  return { store, text };
}
const update = (n: number) => new Uint8Array([n]);
const first = async (store: FsCrdtStore) =>
  (await store.loadUpdates("room")).map((bytes) => bytes[0]);

it("lists a room's log once however many edits follow", async () => {
  const store = new FsCrdtStore(root);
  await Promise.all(
    Array.from({ length: 50 }, (_, i) => store.appendUpdate("room", update(i))),
  );
  expect(listings).toBe(1);
  // Another instance over the same folder continues the numbering.
  await new FsCrdtStore(root).appendUpdate("room", update(50));
  // And the first one, whose remembered number is now taken, does not write over it.
  await store.appendUpdate("room", update(51));
  expect(await first(store)).toEqual(Array.from({ length: 52 }, (_, i) => i));
});

it.each([true, false])("keeps every edit of two instances that share a folder (hard links: %s)", async (links) => {
  hardLinks = links;
  const stores = [new FsCrdtStore(root), new FsCrdtStore(root)] as const;
  for (let i = 0; i < 10; i++) await stores[i % 2]!.appendUpdate("room", update(i));
  expect(await first(stores[0])).toEqual(Array.from({ length: 10 }, (_, i) => i));
  expect((await log()).every((name) => name.endsWith(".bin"))).toBe(true);
});

it("keeps every edit when two instances append at the same moment", async () => {
  const stores = [new FsCrdtStore(root), new FsCrdtStore(root)] as const;
  await Promise.all(
    Array.from({ length: 40 }, (_, i) => stores[i % 2]!.appendUpdate("room", update(i))),
  );
  expect((await first(stores[0])).sort((a, b) => a! - b!)).toEqual(Array.from({ length: 40 }, (_, i) => i));
});

it("syncs an edit before giving it its name, and the folder after", async () => {
  const store = new FsCrdtStore(root);
  await store.appendUpdate("room", update(0));
  expect(steps.slice(0, 3)).toEqual(["sync file", "link", "sync folder"]);
  expect(steps.slice(3).every((step) => step === "sync folder")).toBe(true);
});

it("keeps edits whose folder sync failed, and never reuses their number", async () => {
  const store = new FsCrdtStore(root);
  await store.appendUpdate("room", update(0));
  // The file is in place, but the write was not confirmed.
  failSync = (path) => path.endsWith("updates");
  await expect(store.appendUpdate("room", update(1))).rejects.toThrow("sync failed");
  // This one never reached its final name, so its number stays free.
  failSync = (path) => path.includes(".tmp-");
  await expect(store.appendUpdate("room", update(2))).rejects.toThrow("sync failed");
  failSync = undefined;
  await store.appendUpdate("room", update(3));
  expect(await first(store)).toEqual([0, 1, 3]);
  expect(await log()).toEqual(
    ["0", "1", "2"].map((n) => n.padStart(12, "0") + ".bin"),
  );
});

const files = (...numbers: number[]) => numbers.map((n) => `${String(n).padStart(12, "0")}.bin`);

it("never uses a log number again after a compaction, finished or not", async () => {
  const { store, text } = await typedRoom();
  await store.compact("room");
  await store.appendUpdate("room", text.edit("c"));
  expect(await log()).toEqual(files(2, 3));
  // The folded state is written but not confirmed, so the files it holds stay.
  failSync = (path) => path.endsWith("room");
  await expect(store.compact("room")).rejects.toThrow("sync failed");
  failSync = undefined;
  await store.appendUpdate("room", text.edit("d"));
  expect(await log()).toEqual(files(2, 3, 4, 5));
  expect(text.read(await store.loadUpdates("room"))).toBe("abcd");
});

it("folds the snapshot of an earlier release into the log", async () => {
  const { store, text } = await typedRoom();
  const snapshot = join(root, "crdt/room/snapshot.bin");
  await writeFile(snapshot, compactUpdates(await store.loadUpdates("room")));
  await rm(join(root, "crdt/room/updates"), { recursive: true });
  const next = new FsCrdtStore(root);
  await next.appendUpdate("room", text.edit("c"));
  await next.compact("room");
  expect(await readdir(join(root, "crdt/room"))).toEqual(["updates"]);
  expect(text.read(await next.loadUpdates("room"))).toBe("abc");
});

it("loses nothing another instance appends or folds during a compaction", async () => {
  const { store, text } = await typedRoom();
  const other = new FsCrdtStore(root);
  // Appended after this compaction read the log.
  beforeLink = () => other.appendUpdate("room", text.edit("c"));
  await store.compact("room");
  expect(text.read(await other.loadUpdates("room"))).toBe("abc");
  // Folded, and appended to, while a slower compaction holds the older log.
  beforeLink = async () => {
    await other.appendUpdate("room", text.edit("d"));
    await other.compact("room");
    await other.appendUpdate("room", text.edit("e"));
  };
  await store.compact("room");
  expect(text.read(await store.loadUpdates("room"))).toBe("abcde");
});

it("does not leave an edit under a number that a slower compaction will delete", async () => {
  const { store, text } = await typedRoom(); // its next number is 2
  const other = new FsCrdtStore(root);
  const slow = new FsCrdtStore(root);
  await other.appendUpdate("room", text.edit("c")); // takes 2
  beforeLink = async () => {
    await other.compact("room"); // frees 0 to 2
    await store.appendUpdate("room", text.edit("d"));
  };
  await slow.compact("room"); // deletes 0 to 2
  expect(text.read(await slow.loadUpdates("room"))).toBe("abcd");
});

it("reads the whole log when another instance folds it meanwhile", async () => {
  const { store, text } = await typedRoom();
  beforeRead = () => new FsCrdtStore(root).compact("room");
  expect(text.read(await store.loadUpdates("room"))).toBe("ab");
});

it("syncs each folder once in the first durability check, after every file", async () => {
  const store = new FsCrdtStore(root);
  for (let i = 0; i < 5; i++) await store.appendUpdate("room", update(i));
  steps.length = 0;
  await new FsCrdtStore(root).flush("room");
  // The folders are updates, room, crdt and the root.
  expect(steps).toEqual([
    ...Array.from({ length: 5 }, () => "sync file"),
    ...Array.from({ length: 4 }, () => "sync folder"),
  ]);
  for (const part of ["000000000003.bin", "updates", "room", "crdt"]) {
    failSync = (path) => path.endsWith(part);
    await expect(new FsCrdtStore(root).flush("room")).rejects.toThrow("sync failed");
  }
});
