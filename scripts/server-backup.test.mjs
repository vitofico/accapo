import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBackup,
  verifyBackup,
  restoreBackup,
  activateRestore,
} from "./server-backup.mjs";

test("coherent offline backup verifies and restores while original stores are unavailable", async () => {
  const root = await mkdtemp(join(tmpdir(), "galley-backup-"));
  try {
    const stores = Object.fromEntries(
      ["data", "crdt", "connector"].map((name) => [name, join(root, name)]),
    );
    await Promise.all(Object.values(stores).map((path) => mkdir(path)));
    await writeFile(join(stores.data, "membership.json"), '{"owner":"alice"}');
    await writeFile(join(stores.crdt, "room.bin"), new Uint8Array([0, 1, 255]));
    await writeFile(
      join(stores.connector, "checkpoint.json"),
      '{"source":"before"}',
    );
    await mkdir(join(stores.crdt, "assets"));
    await writeFile(
      join(stores.crdt, "assets", "image.bin"),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    const backup = join(root, "backup"),
      restored = join(root, "restored");
    await assert.rejects(createBackup({ stores }, backup, false), /writers/);
    await createBackup({ stores }, backup, true);
    assert.equal((await verifyBackup(backup)).files.length, 4);
    for (const [name, path] of Object.entries(stores))
      await rename(path, path + "-offline");
    await restoreBackup(backup, restored, true);
    assert.deepEqual(
      await readFile(join(restored, "crdt", "room.bin")),
      Buffer.from([0, 1, 255]),
    );
    assert.deepEqual(
      await readFile(join(restored, "crdt", "assets", "image.bin")),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    assert.equal(
      await readFile(join(restored, "connector", "checkpoint.json"), "utf8"),
      '{"source":"before"}',
    );
    assert.equal(
      JSON.parse(
        await readFile(join(restored, "data", "RESTORE-QUARANTINE.json")),
      ).format,
      1,
    );
    await assert.rejects(restoreBackup(backup, restored, true), /EEXIST/);
    await assert.rejects(activateRestore(restored, {}, true), /reconciliation/);
    const manifest = await verifyBackup(backup);
    await activateRestore(
      restored,
      {
        format: 1,
        backupCreatedAt: manifest.createdAt,
        lifecycleReconciled: true,
        credentialsRotated: true,
      },
      true,
    );
    await assert.rejects(
      readFile(join(restored, "data", "RESTORE-QUARANTINE.json")),
      /ENOENT/,
    );
    await writeFile(join(backup, "crdt", "room.bin"), "changed");
    await assert.rejects(verifyBackup(backup), /match/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("a reported backup or restore is on disk, down to its directories", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "galley-backup-"));
  const probe = await open(root, "r");
  const handles = Object.getPrototypeOf(probe);
  await probe.close();
  const synced = new Set();
  const sync = handles.sync;
  t.mock.method(handles, "sync", async function () {
    synced.add((await this.stat()).ino);
    return sync.call(this);
  });
  // Every file and directory of the result, and the directory that names it.
  const unsynced = async (target) => {
    const missing = [];
    for (const path of [
      "..",
      ".",
      ...(await readdir(target, { recursive: true })),
    ])
      if (!synced.has((await stat(join(target, path))).ino)) missing.push(path);
    return missing;
  };
  try {
    const stores = { data: join(root, "data"), crdt: join(root, "crdt") };
    await mkdir(join(stores.crdt, "assets", "deep"), { recursive: true });
    await mkdir(stores.data);
    await writeFile(join(stores.data, "membership.json"), "{}");
    await writeFile(join(stores.crdt, "assets", "deep", "image.bin"), "image");
    const backup = join(root, "backup"),
      restored = join(root, "restored");
    await createBackup({ stores }, backup, true);
    assert.deepEqual(await unsynced(backup), []);
    synced.clear();
    await restoreBackup(backup, restored, true);
    assert.deepEqual(await unsynced(restored), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("backup rejects links and overlapping destinations", async () => {
  const root = await mkdtemp(join(tmpdir(), "galley-backup-"));
  try {
    const data = join(root, "data"),
      crdt = join(root, "crdt");
    await mkdir(data);
    await mkdir(crdt);
    await assert.rejects(
      createBackup({ stores: { data, crdt } }, join(data, "backup"), true),
      /outside/,
    );
    await symlink(crdt, join(data, "link"));
    await assert.rejects(
      createBackup({ stores: { data, crdt } }, join(root, "backup"), true),
      /symbolic/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("activation resumes an interrupted matching attestation and remains idempotent", async () => {
  const root = await mkdtemp(join(tmpdir(), "galley-activation-"));
  try {
    const report = {
      format: 1,
      backupCreatedAt: "2026-12-11T00:00:00.000Z",
      lifecycleReconciled: true,
      credentialsRotated: true,
    };
    const stores = ["data", "crdt", "connector"];
    for (const role of stores) {
      await mkdir(join(root, role));
      await writeFile(
        join(root, role, "RESTORE-QUARANTINE.json"),
        JSON.stringify({ format: 1, backupCreatedAt: report.backupCreatedAt }),
      );
    }
    // State after durable attestation publication and one marker removal, then process death.
    const prior = {
      ...report,
      stores,
      activatedAt: "2026-12-11T00:01:00.000Z",
    };
    await writeFile(
      join(root, "RESTORE-RECONCILIATION.json"),
      JSON.stringify(prior),
    );
    await rm(join(root, "data", "RESTORE-QUARANTINE.json"));
    await assert.rejects(
      activateRestore(
        root,
        { ...report, backupCreatedAt: "different-snapshot" },
        true,
      ),
      /different reconciliation/,
    );
    const result = await activateRestore(root, report, true);
    assert.equal(Object.keys(result.stores).length, 3);
    for (const role of stores)
      await assert.rejects(
        readFile(join(root, role, "RESTORE-QUARANTINE.json")),
        /ENOENT/,
      );
    assert.deepEqual(
      JSON.parse(
        await readFile(join(root, "RESTORE-RECONCILIATION.json"), "utf8"),
      ),
      prior,
    );
    assert.deepEqual(await activateRestore(root, report, true), result);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
