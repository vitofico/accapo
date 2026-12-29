import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { writeAtomic } from "./atomic-write.js";
import { FsConnectorCheckpoints } from "./fs-connector-activity.js";
import { FsConnectorTokenStore } from "./fs-connector-tokens.js";
import { FsGroupStore } from "./fs-groups.js";

/** What the stores asked the disk to do, in order. */
const steps: string[] = [];
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const sync = handle.sync.bind(handle);
      const kind = String(args[0]).includes(".tmp-") ? "file" : "folder";
      handle.sync = async () => {
        steps.push(`sync ${kind}`);
        await sync();
      };
      return handle;
    },
    rename: async (from: string, to: string) => {
      steps.push("rename");
      await real.rename(from, to);
    },
  };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-atomic-"));
  steps.length = 0;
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
