#!/usr/bin/env node
/** Offline, coordinated backups. All writers MUST be stopped before create/restore. */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  open,
  link,
  unlink,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
  chmod,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const ROLES = new Set(["data", "crdt", "connector", "sessions"]);
const nested = (root, path) => path === root || path.startsWith(root + sep);
function safePath(path) {
  return (
    typeof path === "string" &&
    path !== "" &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !isAbsolute(path) &&
    path.split("/").every((p) => p !== "" && p !== "." && p !== "..")
  );
}
async function fingerprint(path) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const bytes of createReadStream(path)) {
    hash.update(bytes);
    size += bytes.length;
  }
  return { sha256: hash.digest("hex"), size };
}
async function inventory(root, prefix = "") {
  if (!(await lstat(root)).isDirectory())
    throw Error("A store must be a real directory");
  const files = [];
  for (const entry of (await readdir(join(root, prefix))).sort()) {
    const path = prefix ? `${prefix}/${entry}` : entry;
    if (!safePath(path)) throw Error("Unsupported backup path");
    const info = await lstat(join(root, path));
    if (info.isSymbolicLink())
      throw Error("Backup stores must not contain symbolic links");
    if (info.isDirectory()) files.push(...(await inventory(root, path)));
    else if (info.isFile())
      files.push({ path, ...(await fingerprint(join(root, path))) });
    else
      throw Error(
        "Backup stores must contain only regular files and directories",
      );
  }
  return files;
}
function storesOf(config) {
  const entries = Object.entries(config.stores ?? {});
  if (
    !entries.some(([role]) => role === "data") ||
    !entries.some(([role]) => role === "crdt")
  )
    throw Error("data and crdt stores are required");
  for (const [role, path] of entries)
    if (!ROLES.has(role) || typeof path !== "string" || !isAbsolute(path))
      throw Error("Invalid store configuration");
  const roots = entries.map(([, path]) => resolve(path));
  for (let i = 0; i < roots.length; i++)
    for (let j = i + 1; j < roots.length; j++)
      if (nested(roots[i], roots[j]) || nested(roots[j], roots[i]))
        throw Error("Store roots must be distinct and non-nested");
  return entries
    .map(([role, path]) => [role, resolve(path)])
    .sort(([a], [b]) => a.localeCompare(b));
}
/** Success is only reported for bytes a power loss cannot take back. */
async function syncPath(path) {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function writeSynced(path, text, flag = "w") {
  await writeFile(path, text, { mode: 0o600, flag });
  await syncPath(path);
}
async function copyEntries(source, target, files) {
  await mkdir(target, { recursive: true, mode: 0o700 });
  const directories = new Set([target]);
  for (const file of files) {
    const destination = join(target, file.path);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await copyFile(join(source, file.path), destination);
    await chmod(destination, 0o600);
    await syncPath(destination);
    for (
      let path = dirname(destination);
      !directories.has(path);
      path = dirname(path)
    )
      directories.add(path);
  }
  for (const directory of directories) await syncPath(directory);
}
export async function createBackup(config, destination, writersStopped) {
  if (!writersStopped)
    throw Error("Stop every writer and pass --writers-stopped");
  const stores = storesOf(config),
    target = resolve(destination);
  for (const [, root] of stores)
    if (nested(root, target) || nested(target, root))
      throw Error("Backup must be outside store roots");
  await mkdir(target, { mode: 0o700 }); // existing destinations are never overwritten
  try {
    const manifest = {
      format: 1,
      createdAt: new Date().toISOString(),
      consistency: "writers-stopped",
      stores: {},
      files: [],
    };
    for (const [role, root] of stores) {
      const files = await inventory(root);
      manifest.stores[role] = files.length;
      manifest.files.push(...files.map((file) => ({ store: role, ...file })));
      await copyEntries(root, join(target, role), files);
      // Catch a writer/mount change during copy. This does not replace the required write pause.
      if (JSON.stringify(files) !== JSON.stringify(await inventory(root)))
        throw Error("Store changed during backup; keep all writers stopped");
    }
    await writeSynced(
      join(target, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      "wx",
    );
    await verifyBackup(target);
    await syncPath(target);
    await syncPath(dirname(target));
    return manifest;
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}
export async function verifyBackup(directory) {
  const root = resolve(directory);
  if (!(await lstat(root)).isDirectory())
    throw Error("Backup must be a real directory");
  const manifest = JSON.parse(
    await readFile(join(root, "manifest.json"), "utf8"),
  );
  if (
    manifest.format !== 1 ||
    manifest.consistency !== "writers-stopped" ||
    !manifest.stores ||
    !Array.isArray(manifest.files)
  )
    throw Error("Invalid backup manifest");
  if (
    !Object.hasOwn(manifest.stores, "data") ||
    !Object.hasOwn(manifest.stores, "crdt")
  )
    throw Error("Missing required stores");
  for (const [role, count] of Object.entries(manifest.stores)) {
    if (!ROLES.has(role) || !Number.isSafeInteger(count) || count < 0)
      throw Error("Invalid store manifest");
    const expected = manifest.files
      .filter((file) => file.store === role)
      .map(({ store: _store, ...file }) => file);
    if (
      expected.length !== count ||
      expected.some(
        (f) =>
          !safePath(f.path) ||
          !/^[a-f0-9]{64}$/.test(f.sha256) ||
          !Number.isSafeInteger(f.size) ||
          f.size < 0,
      )
    )
      throw Error("Invalid file manifest");
    if (
      JSON.stringify(await inventory(join(root, role))) !==
      JSON.stringify(expected)
    )
      throw Error("Backup content does not match manifest");
  }
  if (manifest.files.some((f) => !Object.hasOwn(manifest.stores, f.store)))
    throw Error("Unknown file store");
  return manifest;
}
export async function restoreBackup(source, destination, writersStopped) {
  if (!writersStopped)
    throw Error("Stop every writer and pass --writers-stopped");
  const manifest = await verifyBackup(source),
    target = resolve(destination);
  if (nested(resolve(source), target) || nested(target, resolve(source)))
    throw Error("Restore must be outside backup");
  await mkdir(target, { mode: 0o700 });
  try {
    for (const role of Object.keys(manifest.stores)) {
      const files = manifest.files.filter((f) => f.store === role);
      await copyEntries(join(source, role), join(target, role), files);
      if (
        JSON.stringify(await inventory(join(target, role))) !==
        JSON.stringify(files.map(({ store: _store, ...f }) => f))
      )
        throw Error("Restored content verification failed");
      // Existing startup guards require reconciliation of deletion/revocation state first.
      await writeSynced(
        join(target, role, "RESTORE-QUARANTINE.json"),
        JSON.stringify({
          format: 1,
          restoredAt: new Date().toISOString(),
          backupCreatedAt: manifest.createdAt,
        }) + "\n",
      );
      await syncPath(join(target, role));
    }
    await syncPath(target);
    await syncPath(dirname(target));
    return manifest;
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}
/** Operator reconciliation is explicit: the tool cannot infer post-backup revocations. */
export async function activateRestore(directory, report, writersStopped) {
  if (
    !writersStopped ||
    report?.format !== 1 ||
    report.lifecycleReconciled !== true ||
    report.credentialsRotated !== true ||
    typeof report.backupCreatedAt !== "string"
  )
    throw Error(
      "A lifecycle reconciliation and credential rotation report is required with --writers-stopped",
    );
  const normalized = {
    format: 1,
    backupCreatedAt: report.backupCreatedAt,
    lifecycleReconciled: true,
    credentialsRotated: true,
  };
  const root = resolve(directory),
    roles = [],
    recordPath = join(root, "RESTORE-RECONCILIATION.json");
  let existing = null;
  try {
    existing = JSON.parse(await readFile(recordPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const matching = (value) =>
    value &&
    Object.entries(normalized).every(
      ([key, expected]) => value[key] === expected,
    ) &&
    Array.isArray(value.stores) &&
    value.stores.length === new Set(value.stores).size &&
    value.stores.every((role) => ROLES.has(role));
  if (existing && !matching(existing))
    throw Error("A different reconciliation report is already recorded");
  for (const role of ROLES) {
    try {
      if (!(await lstat(join(root, role))).isDirectory())
        throw Error("Restored store must be a real directory");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    roles.push(role);
    try {
      const marker = JSON.parse(
        await readFile(join(root, role, "RESTORE-QUARANTINE.json"), "utf8"),
      );
      if (marker.backupCreatedAt !== normalized.backupCreatedAt)
        throw Error("Reconciliation report does not match this restore");
    } catch (error) {
      // A matching durable record authorizes resuming removal after interruption.
      if (error.code !== "ENOENT" || !existing) throw error;
    }
  }
  if (!roles.includes("data") || !roles.includes("crdt"))
    throw Error("No complete restored stores found");
  if (
    existing &&
    JSON.stringify([...existing.stores].sort()) !==
      JSON.stringify([...roles].sort())
  )
    throw Error(
      "Recorded reconciliation store set does not match this restore",
    );
  if (!existing) {
    // Publish a fully written/fsynced attestation atomically before deleting ANY fence.
    const temporary = join(
      root,
      `.reconciliation-${randomBytes(12).toString("hex")}.tmp`,
    );
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(
        JSON.stringify({
          ...normalized,
          stores: roles,
          activatedAt: new Date().toISOString(),
        }) + "\n",
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, recordPath);
    } catch (error) {
      if (
        error.code !== "EEXIST" ||
        !matching(JSON.parse(await readFile(recordPath, "utf8")))
      )
        throw error;
    } finally {
      await unlink(temporary);
    }
  }
  await syncPath(recordPath);
  await syncPath(root);
  for (const role of roles) {
    await rm(join(root, role, "RESTORE-QUARANTINE.json"), { force: true });
    await syncPath(join(root, role));
  }
  return {
    stores: Object.fromEntries(roles.map((role) => [role, 0])),
    files: [],
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [mode, source, destination, ...flags] = process.argv.slice(2);
    const stopped = flags.includes("--writers-stopped");
    let manifest;
    if (mode === "create" && source && destination)
      manifest = await createBackup(
        JSON.parse(await readFile(source, "utf8")),
        destination,
        stopped,
      );
    else if (mode === "verify" && source && !destination)
      manifest = await verifyBackup(source);
    else if (mode === "activate" && source && destination)
      manifest = await activateRestore(
        source,
        JSON.parse(await readFile(destination, "utf8")),
        stopped,
      );
    else if (mode === "restore" && source && destination)
      manifest = await restoreBackup(source, destination, stopped);
    else
      throw Error(
        "Usage: server-backup.mjs create <config.json> <new-backup> --writers-stopped | activate <restored-root> <reconciliation.json> --writers-stopped | verify <backup> | restore <backup> <new-root> --writers-stopped",
      );
    process.stdout.write(
      JSON.stringify({
        ok: true,
        stores: Object.keys(manifest.stores).length,
        files: manifest.files.length,
        quarantined: mode === "restore",
      }) + "\n",
    );
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
