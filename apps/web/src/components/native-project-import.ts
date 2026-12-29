/** Native source bundles share the existing human review/create flow with ZIP imports. */
import {
  importLatexProject,
  normalizeNewlines,
  type ImportLatexProjectInput,
  type ImportLatexProjectResult,
  type LatexProjectInputFile,
  type LatexProjectReport,
} from "@galley/agent";
import {
  portableWorkbenchFromTree,
  PORTABLE_WORKBENCH_PATH,
} from "@galley/collab";
import { readPortableHistory, verifyBackupFiles, type PortableHistory } from "../project-backup.js";
import { isSafeProjectPath } from "@galley/shared";
import { ui } from "../ui-locale.js";
import {
  archiveTooLarge,
  entryTooLarge,
  MAX_ENTRY_BYTES,
  MAX_ENTRY_COUNT,
  MAX_ZIP_BYTES,
  readProjectZip,
  sanitizePath,
  ZipImportError,
} from "./import-project.js";

/** Decode ONLY the bounded regular-file ustar format emitted by bundleProject,
 * including the PAX path record it writes for a path ustar cannot hold. */
export function readNativeProjectTar(
  input: ArrayBuffer | Uint8Array,
  maxBytes = MAX_ZIP_BYTES,
  maxEntryBytes = MAX_ENTRY_BYTES,
): ImportLatexProjectInput {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length > maxBytes) throw archiveTooLarge(bytes.length, maxBytes);
  const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const files: LatexProjectInputFile[] = [];
  let offset = 0,
    ended = false,
    paxPath: string | undefined;
  const text = (block: Uint8Array, start: number, length: number) =>
    decode.decode(block.subarray(start, start + length)).split("\0")[0]!;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) {
      ended = true;
      break;
    }
    if (files.length >= MAX_ENTRY_COUNT)
      throw new ZipImportError(
        "too-many-entries",
        "Source bundle has too many files",
      );
    if (text(header, 257, 6) !== "ustar")
      throw new ZipImportError(
        "bad-data",
        "Only native Accapo ustar source bundles are supported",
      );
    const numeric = (start: number, length: number) => {
      const value = text(header, start, length).trim();
      if (!/^[0-7]+$/.test(value))
        throw new ZipImportError("bad-data", "Invalid tar numeric field");
      return Number.parseInt(value, 8);
    };
    const expected = numeric(148, 8);
    const checksum = header.reduce(
      (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
      0,
    );
    if (checksum !== expected)
      throw new ZipImportError(
        "bad-data",
        "Source bundle header checksum does not match",
      );
    const size = numeric(124, 12),
      type = header[156];
    if (type === 120) {
      if (size > MAX_PAX_BYTES || offset + size > bytes.length)
        throw new ZipImportError("bad-data", "Invalid tar path record");
      paxPath = readPaxPath(decode.decode(bytes.subarray(offset, offset + size)));
      offset += Math.ceil(size / 512) * 512;
      continue;
    }
    const prefix = text(header, 345, 155),
      name = text(header, 0, 100),
      path = paxPath ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = undefined;
    if (
      sanitizePath(path) !== path ||
      path.split("/").some((part) => !part || part === ".")
    )
      throw new ZipImportError(
        "unsafe-path",
        "Source bundle contains an unsafe path",
      );
    if (type !== 48 && type !== 0)
      throw new ZipImportError(
        "bad-data",
        "Source bundle contains unsupported entry types",
      );
    if (size > maxEntryBytes) throw entryTooLarge(path, maxEntryBytes);
    if (offset + size > bytes.length)
      throw new ZipImportError("truncated", "Source bundle entry is truncated");
    const data = bytes.slice(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (path === ".galley/project.json" || path === PORTABLE_WORKBENCH_PATH)
      files.push({ path, text: decode.decode(data), bytes: data });
    else files.push({ path, binary: true, bytes: data });
  }
  if (!ended || files.length === 0)
    throw new ZipImportError("bad-data", "Not a complete native source bundle");
  // The native manifest identifies text bodies even when they have no extension.
  // Binary archive entries remain bytes unless their original text path is listed.
  const manifest = files.find((file) => file.path === ".galley/project.json");
  if (manifest?.text) {
    let declared: unknown;
    try {
      declared = JSON.parse(manifest.text).files;
    } catch {
      throw new Error("Native project manifest is invalid");
    }
    if (!Array.isArray(declared))
      throw new Error("Native project text manifest is invalid");
    const textPaths = new Set(
      declared.flatMap((entry) =>
        entry && typeof entry.path === "string" && isSafeProjectPath(entry.path)
          ? [entry.path]
          : [],
      ),
    );
    for (let index = 0; index < files.length; index++) {
      const file = files[index]!;
      if (file.bytes && textPaths.has(`/${file.path}`))
        files[index] = {
          path: file.path,
          text: decode.decode(file.bytes),
          bytes: file.bytes,
        };
    }
  }
  return { files };
}

/** Room for the longest project path, 1,024 characters of up to 4 bytes. */
const MAX_PAX_BYTES = 8 * 1024;

/** The writer emits exactly one record, `<length> path=<path>\n`. */
function readPaxPath(record: string): string {
  const path = /^\d+ path=([^\n]+)\n$/.exec(record)?.[1];
  if (path === undefined)
    throw new ZipImportError("bad-data", "Invalid tar path record");
  return path;
}

/** The projects of one device backup hold up to 256 MiB, plus headers and receipt. */
const MAX_DEVICE_BACKUP_BYTES = 260 * 1024 * 1024;

export interface BackupProject {
  name: string;
  /** The project's own source bundle. */
  bytes: Uint8Array;
}

/**
 * The projects inside a backup of several projects (`buildDeviceDataExport`),
 * or null when the file is any other archive.
 */
export async function readBackupProjects(
  file: Blob,
): Promise<BackupProject[] | null> {
  // The first tar field is the path of the first file.
  if ((await file.slice(0, 9).text()) !== "projects/") return null;
  if (file.size > MAX_DEVICE_BACKUP_BYTES)
    throw archiveTooLarge(file.size, MAX_DEVICE_BACKUP_BYTES);
  const { files } = readNativeProjectTar(
    await file.arrayBuffer(),
    MAX_DEVICE_BACKUP_BYTES,
    MAX_DEVICE_BACKUP_BYTES,
  );
  const entries = new Map(files.map((entry) => [entry.path, entry.bytes]));
  const receipt = entries.get("receipt.json");
  if (!receipt || entries.has(".galley/project.json")) return null;
  let completed: unknown;
  try {
    completed = JSON.parse(new TextDecoder().decode(receipt)).completed;
  } catch {
    return null;
  }
  if (!Array.isArray(completed)) return null;
  const projects = completed.flatMap((item) => {
    const bytes = entries.get(item?.archive);
    return bytes && typeof item.name === "string"
      ? [{ name: item.name, bytes }]
      : [];
  });
  return projects.length ? projects : null;
}

/** Validate metadata before conversion can normalize/deduplicate paths. */
export function prepareProjectImport(
  tree: ImportLatexProjectInput,
  nativeOnly = false,
): ImportLatexProjectResult {
  portableWorkbenchFromTree(tree.files);
  const safeInput = tree.files.filter((file) => {
    if (file.path.includes("\\") || file.path.split("/").includes(".."))
      return false;
    const canonical = file.path.startsWith("/") ? file.path : `/${file.path}`;
    const normalized = canonical
      .split("/")
      .filter((part) => part && part !== ".")
      .join("/");
    if (normalized !== PORTABLE_WORKBENCH_PATH) return true;
    return (
      file.path === PORTABLE_WORKBENCH_PATH ||
      file.path === `/${PORTABLE_WORKBENCH_PATH}`
    );
  });
  const manifests = tree.files.filter(
    (file) => file.path === ".galley/project.json",
  );
  if (manifests.length > 1)
    throw new Error("Native project manifest is duplicate");
  const manifest = manifests[0];
  if (manifest) {
    return preserveNativeProject(safeInput, manifest);
  }
  if (nativeOnly)
    throw new Error("Native source bundle requires a project manifest");
  return importLatexProject({ files: safeInput, resolveDocumentLinks:true });
}

/** Native projects are an exact source tree, never a LaTeX conversion request. */
function preserveNativeProject(
  files: LatexProjectInputFile[],
  manifest: LatexProjectInputFile,
): ImportLatexProjectResult {
  let data: { schema?: unknown; main?: unknown; files?: unknown };
  try {
    data = JSON.parse(manifest.text ?? "");
  } catch {
    throw new Error("Native project manifest is invalid");
  }
  if (
    data.schema !== "galley.project/v1" ||
    typeof data.main !== "string" ||
    !isSafeProjectPath(data.main) ||
    !Array.isArray(data.files)
  )
    throw new Error("Native project manifest is invalid");
  const declared = new Set<string>();
  for (const entry of data.files) {
    if (
      !entry ||
      typeof entry.path !== "string" ||
      !isSafeProjectPath(entry.path) ||
      declared.has(entry.path)
    )
      throw new Error("Native text manifest has unsafe or duplicate paths");
    declared.add(entry.path);
  }
  const result: ImportLatexProjectResult & { report: { nativeSource: true } } = {
    files: [],
    mainPath: data.main,
    binaryFiles: [],
    report: {
      nativeSource: true,
      outcomes: [],
      unconverted: [],
      unresolvedIncludes: [],
      assets: [],
      warnings: [],
    },
  };
  const report: LatexProjectReport = result.report;
  const seen = new Set<string>();
  const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const file of files) {
    const path = file.path.startsWith("/") ? file.path : `/${file.path}`;
    const workbench = path === `/${PORTABLE_WORKBENCH_PATH}`;
    const instructions = path === "/.galley/instructions";
    if (!isSafeProjectPath(path) && !workbench && !instructions) {
      report.outcomes.push({
        sourcePath: path,
        outputPath: null,
        action: "skipped",
        orphaned: false,
        note: "Reserved or unsafe path excluded",
      });
      continue;
    }
    if (seen.has(path))
      throw new Error("Native project has duplicate file paths");
    seen.add(path);
    if (declared.has(path) || workbench || instructions) {
      const text = file.bytes ? decode.decode(file.bytes) : file.text;
      if (typeof text !== "string")
        throw new Error(`Native text body is unavailable: ${path}`);
      result.files.push({ path, text });
      report.outcomes.push({
        sourcePath: path,
        outputPath: path,
        action: "passthrough",
        orphaned: false,
        note: "Native source preserved verbatim",
      });
    } else {
      const bytes =
        file.bytes ??
        (typeof file.text === "string"
          ? new TextEncoder().encode(file.text)
          : undefined);
      if (!bytes) throw new Error(`Native binary body is unavailable: ${path}`);
      result.binaryFiles.push({ path, bytes });
      report.assets.push({ path, referencedBy: [] });
      report.outcomes.push({
        sourcePath: path,
        outputPath: null,
        action: "asset",
        orphaned: false,
        note: "Native binary bytes preserved",
      });
    }
  }
  if (
    [...declared].some(
      (path) => !result.files.some((file) => file.path === path),
    ) ||
    !result.files.some((file) => file.path === data.main)
  )
    throw new Error(
      "Native project main or declared text entry is unavailable",
    );
  result.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  result.binaryFiles.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  return result;
}

export async function readProjectArchive(
  input: ArrayBuffer | Uint8Array,
  filename: string,
): Promise<ImportLatexProjectResult & { portableHistory?: PortableHistory }> {
  const native = /\.tar$/i.test(filename);
  const tree: Awaited<ReturnType<typeof readProjectZip>> = native
    ? readNativeProjectTar(input)
    : await readProjectZip(input, { preserveTextBytes: true });
  await verifyBackupFiles(tree.files);
  const portableHistory = await readPortableHistory(tree.files);
  if (portableHistory?.collaboration && !native)
    throw new Error("Collaboration metadata requires a native .tar recovery archive.");
  const result = prepareProjectImport(tree, native);
  // Archives of an Accapo project keep their exact text.
  if (!native && !portableHistory)
    for (const file of result.files) file.text = normalizeNewlines(file.text);
  if (tree.legacyEncoded)
    result.report.warnings.push({
      kind: "legacy-encoding",
      message: ui(
        "Converted from an older text encoding (Windows-1252). Check the accented letters in {files}.",
      ).replace("{files}", () => tree.legacyEncoded!.join(", ")),
    });
  return { ...result, ...(portableHistory ? { portableHistory } : {}) };
}
