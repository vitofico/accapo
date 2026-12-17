import {
  BLOB_MAX_TRANSFER_BYTES,
  isValidHash,
  isValidMime,
  type ProjectSnapshot,
} from "@galley/collab";
import { isSafeProjectPath } from "@galley/shared";

export interface DuplicateGroup {
  kind: "text" | "binary";
  paths: string[];
}

/** Match exact, nonblank text and existing asset pointers locally. Only paths
 * leave the scan. Filenames, extensions and MIME labels never imply equality. */
export function duplicateGroups(snapshot: ProjectSnapshot): DuplicateGroup[] {
  const ambiguous = new Set(snapshot.duplicatePaths);
  const visible = (path: string) =>
    !ambiguous.has(path) && isSafeProjectPath(path);
  const text = new Map<string, string[]>();
  const assets = new Map<string, string[]>();
  function collect(index: Map<string, string[]>, key: string, path: string) {
    const paths = index.get(key);
    if (paths) paths.push(path);
    else index.set(key, [path]);
  }

  for (const file of snapshot.files) {
    if (!file.deleted && visible(file.path) && /\S/.test(file.text))
      collect(text, file.text, file.path);
  }
  for (const file of snapshot.binaryFiles ?? []) {
    if (
      !file.deleted &&
      visible(file.path) &&
      isValidHash(file.hash) &&
      isValidMime(file.mime) &&
      Number.isSafeInteger(file.size) &&
      file.size > 0 &&
      file.size <= BLOB_MAX_TRANSFER_BYTES
    )
      collect(assets, `${file.hash}:${file.size}`, file.path);
  }
  // ProjectSnapshot already orders text and binary rows by path.
  const groups: DuplicateGroup[] = [];
  for (const paths of text.values())
    if (paths.length > 1) groups.push({ kind: "text", paths });
  for (const paths of assets.values())
    if (paths.length > 1) groups.push({ kind: "binary", paths });
  return groups;
}
