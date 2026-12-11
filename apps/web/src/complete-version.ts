/** Complete local versions remain editable trees; metadata is never a live file. */
import {
  materializeProject,
  BLOB_MAX_TRANSFER_BYTES,
  isValidHash,
  isValidMime,
  sha256Hex,
  type ProjectSnapshot,
  type CollabProject,
} from "@galley/collab";
import {
  isSafeProjectPath,
  type Author,
  type VersionedFile,
} from "@galley/shared";
import { restoreTreeAndBinaries } from "./hosted-history.js";
import { restoreProjectFromTree } from "./project-session.js";

export const COMPLETE_VERSION_PATH = ".galley/version.json";
const INSTRUCTIONS = ".galley/instructions";
const WORKBENCH = ".galley/workbench.json";
export interface VersionBinary {
  path: string;
  hash: string;
  size: number;
  mime: string;
}
export interface CompleteVersion {
  schema: "accapo.version/v1";
  binaries: VersionBinary[];
  author?: { name: string; email: string };
}
export interface RestoreSettings {
  instructions?: boolean;
  workbench?: boolean;
}
const canonical = (path: string) => (path.startsWith("/") ? path : `/${path}`);

export async function captureCompleteVersion(
  snapshot: ProjectSnapshot,
  getBytes: (hash: string) => Promise<Uint8Array | undefined>,
  author?: { name: string; email: string },
): Promise<VersionedFile[]> {
  const tree = materializeProject(snapshot, {
    includeInstructions: true,
    includeWorkbench: true,
  });
  if (!tree.ok)
    throw new Error(`Cannot save a complete version: ${tree.detail}`);
  const binaries = (snapshot.binaryFiles ?? [])
    .filter((file) => !file.deleted)
    .map(({ path, hash, size, mime }) => ({ path, hash, size, mime }));
  const result = [
    ...tree.result.files,
    {
      path: COMPLETE_VERSION_PATH,
      text: JSON.stringify({
        schema: "accapo.version/v1",
        binaries,
        ...(author ? { author } : {}),
      } satisfies CompleteVersion),
    },
  ];
  completeVersion(result);
  await verifyVersionAssets(binaries, getBytes);
  return result;
}

export function completeVersion(
  tree: readonly VersionedFile[],
): CompleteVersion | null {
  const entries = tree.filter((file) => file.path === COMPLETE_VERSION_PATH);
  if (!entries.length) return null;
  if (entries.length !== 1)
    throw new Error("Duplicate complete-version metadata");
  const value = JSON.parse(entries[0]!.text) as CompleteVersion;
  if (
    value?.schema !== "accapo.version/v1" ||
    !Array.isArray(value.binaries) ||
    value.binaries.length > 5000
  )
    throw new Error("Invalid complete-version metadata");
  const paths = new Set(
    tree
      .filter((file) => !file.path.startsWith(".galley/"))
      .map((file) => canonical(file.path)),
  );
  for (const file of value.binaries) {
    if (
      !file ||
      !isSafeProjectPath(file.path) ||
      !isValidHash(file.hash) ||
      !isValidMime(file.mime) ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      file.size > BLOB_MAX_TRANSFER_BYTES ||
      paths.has(file.path)
    )
      throw new Error("Invalid complete-version asset");
    paths.add(file.path);
  }
  if (
    value.author &&
    (typeof value.author.name !== "string" ||
      typeof value.author.email !== "string")
  )
    throw new Error("Invalid complete-version author");
  return value;
}

export async function verifyVersionAssets(
  binaries: readonly VersionBinary[],
  getBytes: (hash: string) => Promise<Uint8Array | undefined>,
): Promise<void> {
  const missing: string[] = [];
  for (const file of binaries) {
    const bytes = await getBytes(file.hash).catch(() => undefined);
    if (
      !bytes ||
      bytes.length !== file.size ||
      (await sha256Hex(bytes)) !== file.hash
    )
      missing.push(file.path);
  }
  if (missing.length)
    throw new Error(
      `Complete version assets unavailable: ${missing.join(", ")}`,
    );
}

/** Validate first, then apply one human transaction; no historic CRDT replay. */
export function applyCompleteVersion(
  project: CollabProject,
  tree: VersionedFile[],
  author: Author,
  settings: RestoreSettings = {},
): void {
  const metadata = completeVersion(tree);
  const wantedSettings = new Set([
    ...(settings.instructions ? [INSTRUCTIONS] : []),
    ...(settings.workbench ? [WORKBENCH] : []),
  ]);
  const files = tree.filter(
    (file) =>
      file.path !== COMPLETE_VERSION_PATH &&
      (![INSTRUCTIONS, WORKBENCH].includes(file.path) ||
        wantedSettings.has(file.path)),
  );
  project.doc.transact(() => {
    if (metadata) {
      restoreTreeAndBinaries(
        project,
        files,
        metadata.binaries,
        files
          .filter((file) => !file.path.startsWith(".galley/"))
          .map((file) => canonical(file.path)),
        author,
      );
      // Selecting settings also restores their absence in the checkpoint.
      for (const path of wantedSettings) {
        if (files.some((file) => file.path === path)) continue;
        for (const file of project.snapshot().files)
          if (!file.deleted && canonical(file.path) === `/${path}`)
            project.delete(file.fileId, author);
      }
    } else restoreProjectFromTree(project, files, author);
  });
}

/** Hosted checkpoint hashing intentionally stays the existing text-only contract. */
export function documentVersionTree(tree: VersionedFile[]): VersionedFile[] {
  return tree.filter(
    (file) =>
      ![COMPLETE_VERSION_PATH, INSTRUCTIONS, WORKBENCH].includes(file.path),
  );
}
