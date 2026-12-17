/** Native recovery archives with an integrity manifest and optional named history. */
import {
  materializeProject,
  portableWorkbenchFromTree,
  materializeProjectBinaries,
  sha256Hex,
  writeUstar,
  type ProjectSnapshot,
} from "@galley/collab";
import {
  isSafeProjectPath,
  type CheckResult,
  type CompileInput,
  type VersionedFile,
} from "@galley/shared";
import {
  completeVersion,
  documentVersionTree,
  type VersionBinary,
} from "./complete-version.js";
import {
  MAX_ENTRY_BYTES,
  MAX_ENTRY_COUNT,
  MAX_ZIP_BYTES,
} from "./components/import-project.js";
import {
  readNativeProjectTar,
  prepareProjectImport,
} from "./components/native-project-import.js";
import {
  validateCollaboration,
  type PortableCollaboration,
} from "./portable-collaboration.js";

export const BACKUP_MANIFEST_PATH = ".galley/backup.json";
export const PORTABLE_HISTORY_PATH = ".galley/history.json";
const HISTORY_BLOBS = ".galley/blobs/";
export interface PortableVersion {
  name: string;
  message?: string;
  contributors?: string[];
  createdAt?: number;
  tree: VersionedFile[];
}
export interface PortableHistory {
  collaboration?: PortableCollaboration;
  versions: PortableVersion[];
  blobs: { hash: string; bytes: Uint8Array }[];
}
export interface ArchiveFile {
  path: string;
  bytes?: Uint8Array;
  text?: string;
}
interface BackupManifest {
  schema: "accapo.backup/v1";
  missing: string[];
  entries: { path: string; size: number; sha256: string }[];
}
const encode = (text: string) => new TextEncoder().encode(text);
const fileBytes = (file: ArchiveFile) => file.bytes ?? encode(file.text ?? "");

const historyLimitMessage = "Named history exceeds the 32 MiB entry limit. Choose a smaller history range or export the source bundle.";
export async function collectBackupHistory<T>(
  records: T[],
  load: (record: T) => Promise<PortableVersion>,
  limit = MAX_ENTRY_BYTES,
): Promise<PortableVersion[]> {
  const result: PortableVersion[] = [];
  let length = encode(JSON.stringify({schema:"accapo.history/v1",versions:[],blobPaths:{}})).length;
  for (const record of records) {
    const version = await load(record);
    length += encode(JSON.stringify(version)).length + (result.length ? 1 : 0);
    if (length > limit) throw new Error(historyLimitMessage);
    result.push(version);
  }
  return result;
}

function preflightArchive(sizes: number[]) {
  let total = 1024;
  for (const size of sizes) {
    if (size > MAX_ENTRY_BYTES || !Number.isSafeInteger(size) || size < 0)
      throw new Error("An archive entry exceeds 32 MiB. Choose a smaller history range or source bundle.");
    total += 512 + Math.ceil(size / 512) * 512;
  }
  if (total > MAX_ZIP_BYTES || sizes.length > MAX_ENTRY_COUNT)
    throw new Error("The recovery archive exceeds the native import limits. Choose fewer versions or a smaller source bundle.");
}

export async function buildRecoveryBackup(
  snapshot: ProjectSnapshot,
  getBytes: (hash: string) => Promise<Uint8Array | undefined>,
  versions: PortableVersion[] = [],
  collaboration?: PortableCollaboration,
): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const text = materializeProject(snapshot, {
    includeInstructions: true,
    includeWorkbench: true,
  });
  if (!text.ok || !text.result.manifest.main)
    throw new Error("Project has no complete source tree to back up");
  const blobs = new Map<string, Uint8Array>();
  const missing = new Set<string>();
  const requested: VersionBinary[] = (snapshot.binaryFiles ?? []).filter(
    (file) => !file.deleted,
  );
  // Live paths remain distinct even if they share bytes. History stores only
  // hashes that cannot refer to an existing archive entry.
  const sizes = text.result.files.map(file => encode(file.text).length);
  sizes.push(...requested.map(file => file.size));
  const seen = new Set(requested.map(file => file.hash));
  if (collaboration) validateCollaboration(collaboration, snapshot.files.filter(file => !file.deleted));
  let historyBytes = collaboration ? encode(JSON.stringify(collaboration)).length : 0;
  for (const version of versions) {
    historyBytes += encode(JSON.stringify(version)).length;
    if (historyBytes > MAX_ENTRY_BYTES) throw new Error(historyLimitMessage);
    for (const file of completeVersion(version.tree)?.binaries ?? []) {
      requested.push(file);
      if (!seen.has(file.hash)) sizes.push(file.size);
      seen.add(file.hash);
    }
  }
  if (versions.length || collaboration) sizes.push(historyBytes);
  preflightArchive([...sizes, 0]); // allow at least one header for the final manifest
  for (const file of requested) {
    if (blobs.has(file.hash)) {
      if (blobs.get(file.hash)!.length !== file.size) missing.add(file.path);
      continue;
    }
    const bytes = await getBytes(file.hash).catch(() => undefined);
    if (
      !bytes ||
      bytes.length !== file.size ||
      (await sha256Hex(bytes)) !== file.hash
    )
      missing.add(file.path);
    else blobs.set(file.hash, bytes);
  }
  const missingHistory = versions
    .flatMap((version) => completeVersion(version.tree)?.binaries ?? [])
    .filter(
      (file) =>
        !blobs.has(file.hash) || blobs.get(file.hash)!.length !== file.size,
    )
    .map((file) => file.path);
  if (missingHistory.length)
    throw new Error(
      `Named history has unavailable assets: ${[...new Set(missingHistory)].join(", ")}. Use Source bundle for a live-only recovery copy, or restore missing assets and retry.`,
    );
  const binaries = materializeProjectBinaries(snapshot, blobs);
  if (!binaries.ok) throw new Error(`Cannot back up: ${binaries.detail}`);
  const entries = [
    ...text.result.files.map((file) => ({
      path: file.path,
      bytes: encode(file.text),
    })),
    ...binaries.files.map((file) => ({ path: file.path, bytes: file.bytes })),
  ];
  if (versions.length || collaboration) {
    const historic = new Set(
      versions.flatMap(
        (version) =>
          completeVersion(version.tree)?.binaries.map((file) => file.hash) ??
          [],
      ),
    );
    const livePath = new Map(
      (snapshot.binaryFiles ?? [])
        .filter((file) => !file.deleted)
        .map((file) => [file.hash, file.path.replace(/^\//, "")]),
    );
    const blobPaths: Record<string, string> = {};
    for (const hash of historic) {
      const bytes = blobs.get(hash);
      if (!bytes) continue;
      const existing = livePath.get(hash);
      blobPaths[hash] = existing ?? `${HISTORY_BLOBS}${hash}`;
      if (!existing) entries.push({ path: `${HISTORY_BLOBS}${hash}`, bytes });
    }
    entries.push({
      path: PORTABLE_HISTORY_PATH,
      bytes: encode(
        JSON.stringify({ schema: "accapo.history/v1", versions, blobPaths, collaboration }),
      ),
    });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const manifest: BackupManifest = {
    schema: "accapo.backup/v1",
    missing: [...missing].sort(),
    entries: await Promise.all(
      entries.map(async (file) => ({
        path: file.path,
        size: file.bytes.length,
        sha256: await sha256Hex(file.bytes),
      })),
    ),
  };
  entries.push({
    path: BACKUP_MANIFEST_PATH,
    bytes: encode(JSON.stringify(manifest)),
  });
  if (
    entries.length > MAX_ENTRY_COUNT ||
    entries.some((file) => file.bytes.length > MAX_ENTRY_BYTES)
  )
    throw new Error(
      "This backup exceeds the native import limits. Export smaller projects or fewer named versions.",
    );
  preflightArchive(entries.map(file => file.bytes.length));
  const bytes = writeUstar(entries.map((file) => ({ type: "file", ...file })));
  if (bytes.length > MAX_ZIP_BYTES)
    throw new Error("This backup exceeds the native archive size limit.");
  return { bytes, missing: manifest.missing };
}

export async function verifyBackupFiles(
  files: readonly ArchiveFile[],
): Promise<void> {
  const manifests = files.filter((file) => file.path === BACKUP_MANIFEST_PATH);
  if (!manifests.length) return; // Existing native bundles remain importable.
  if (manifests.length !== 1)
    throw new Error("Duplicate backup integrity manifest");
  const manifest = JSON.parse(
    new TextDecoder().decode(fileBytes(manifests[0]!)),
  ) as BackupManifest;
  if (
    manifest.schema !== "accapo.backup/v1" ||
    !Array.isArray(manifest.entries) ||
    !Array.isArray(manifest.missing) ||
    manifest.entries.length > 5000
  )
    throw new Error("Invalid backup integrity manifest");
  const bodies = new Map(
    files
      .filter((file) => file.path !== BACKUP_MANIFEST_PATH)
      .map((file) => [file.path, file]),
  );
  if (
    bodies.size !== files.length - 1 ||
    bodies.size !== manifest.entries.length
  )
    throw new Error("Backup has duplicate, missing or unexpected entries");
  const seen = new Set<string>();
  for (const entry of manifest.entries) {
    const file = bodies.get(entry.path);
    if (
      !file ||
      seen.has(entry.path) ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0 ||
      !/^[a-f0-9]{64}$/.test(entry.sha256)
    )
      throw new Error("Backup manifest entry is invalid or missing");
    seen.add(entry.path);
    const bytes = fileBytes(file);
    if (
      bytes.length !== entry.size ||
      (await sha256Hex(bytes)) !== entry.sha256
    )
      throw new Error(`Backup integrity mismatch: ${entry.path}`);
  }
}

export async function readPortableHistory(
  files: readonly ArchiveFile[],
): Promise<PortableHistory | undefined> {
  const entries = files.filter((file) => file.path === PORTABLE_HISTORY_PATH);
  if (!entries.length) return undefined;
  if (entries.length !== 1) throw new Error("Duplicate portable history");
  const value = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(fileBytes(entries[0]!)),
  ) as {
    schema: string;
    versions: PortableVersion[];
    blobPaths?: Record<string, string>;
    collaboration?: unknown;
  };
  if (
    value.schema !== "accapo.history/v1" ||
    !Array.isArray(value.versions) ||
    value.versions.length > 1000
  )
    throw new Error("Invalid portable history");
  const needed = new Map<string, number>();
  for (const version of value.versions) {
    if (
      !version ||
      typeof version.name !== "string" ||
      version.name.length > 1000 ||
      !Array.isArray(version.tree) ||
      version.tree.length > 5000 ||
      (version.createdAt !== undefined &&
        (!Number.isSafeInteger(version.createdAt) || version.createdAt < 0)) ||
      (version.message !== undefined && typeof version.message !== "string") ||
      (version.contributors !== undefined &&
        (!Array.isArray(version.contributors) ||
          !version.contributors.every((person) => typeof person === "string")))
    )
      throw new Error("Invalid portable version");
    const paths = new Set<string>();
    for (const file of version.tree) {
      if (
        !file ||
        typeof file.path !== "string" ||
        typeof file.text !== "string" ||
        paths.has(file.path) ||
        (!isSafeProjectPath(`/${file.path}`) &&
          ![
            ".galley/version.json",
            ".galley/project.json",
            ".galley/instructions",
            ".galley/workbench.json",
          ].includes(file.path))
      )
        throw new Error("Invalid portable version tree");
      paths.add(file.path);
    }
    portableWorkbenchFromTree(version.tree);
    const metadata = completeVersion(version.tree);
    for (const file of metadata?.binaries ?? []) {
      if (needed.has(file.hash) && needed.get(file.hash) !== file.size)
        throw new Error("Conflicting historic asset sizes");
      needed.set(file.hash, file.size);
    }
    // Validate the document projection independently of the live import tree.
    prepareProjectImport({ files: documentVersionTree(version.tree) }, true);
  }
  const blobs: PortableHistory["blobs"] = [];
  for (const [hash, size] of needed) {
    const path = value.blobPaths?.[hash] ?? `${HISTORY_BLOBS}${hash}`;
    if (
      typeof path !== "string" ||
      (!isSafeProjectPath(`/${path}`) && path !== `${HISTORY_BLOBS}${hash}`)
    )
      throw new Error("Invalid historic asset path");
    const matches = files.filter((file) => file.path === path);
    if (matches.length > 1) throw new Error("Duplicate historic asset body");
    const body = matches[0];
    if (!body) throw new Error(`Historic asset is missing: ${hash}`);
    const bytes = fileBytes(body);
    if (bytes.length !== size || (await sha256Hex(bytes)) !== hash)
      throw new Error("Historic asset integrity mismatch");
    blobs.push({ hash, bytes });
  }
  const history: PortableHistory = { versions: value.versions, blobs };
  if (value.collaboration !== undefined) {
    const manifest = files.find(file => file.path === BACKUP_MANIFEST_PATH);
    if (!manifest || JSON.parse(new TextDecoder().decode(fileBytes(manifest))).missing.length)
      throw new Error("Collaboration metadata requires a complete native recovery archive.");
    const source = prepareProjectImport({ files: [...files] }, true);
    validateCollaboration(value.collaboration, source.files);
    history.collaboration = value.collaboration;
  }
  return history;
}

/** Compile only a freshly reconstructed scratch input; never mutate the original. */
export async function verifyRecoveryBackup(
  bytes: Uint8Array,
  check: (input: CompileInput) => Promise<CheckResult>,
  options?: { requireManifest?: boolean },
): Promise<{
  files: number;
  assets: number;
  versions: number;
  check: CheckResult;
}> {
  const unpacked = readNativeProjectTar(bytes);
  await verifyBackupFiles(unpacked.files);
  const manifest = unpacked.files.find(
    (file) => file.path === BACKUP_MANIFEST_PATH,
  );
  if (!manifest && options?.requireManifest) throw new Error("Choose a native recovery archive with an integrity manifest.");
  if (
    manifest &&
    (
      JSON.parse(
        new TextDecoder().decode(fileBytes(manifest)),
      ) as BackupManifest
    ).missing.length
  )
    throw new Error(
      "This is an explicitly partial backup; complete recovery cannot be verified.",
    );
  const history = await readPortableHistory(unpacked.files);
  const imported = prepareProjectImport(unpacked, true);
  if (!imported.mainPath) throw new Error("Backup has no entrypoint");
  const input: CompileInput = {
    kind: "project",
    main: imported.mainPath,
    files: imported.files,
    binaryFiles: imported.binaryFiles.map((file) => ({
      path: file.path,
      bytes: file.bytes,
    })),
  };
  return {
    files: imported.files.length,
    assets: imported.binaryFiles.length,
    versions: history?.versions.length ?? 0,
    check: await check(input),
  };
}
