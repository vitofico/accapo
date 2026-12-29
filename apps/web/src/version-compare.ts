/**
 * Pure, offline comparison of two materialized version trees (roadmap #12.6 —
 * "compare two versions"). A version tree is the output of `materializeProject`
 * as stored by `VersionStore.getVersionTree`: a flat `VersionedFile[]` of
 * `{ path, text }`. This module is the read-only data core behind the compare UI
 * the coordinator wires to `HistoryPanel.onCompare` + a per-file diff view.
 *
 * No I/O, no React, no DOM, no deps — fully determined by its inputs (re-running
 * on identical trees yields identical output), so it can't perturb any shipped
 * path. `exactOptionalPropertyTypes` is ON: the optional text fields are attached
 * with a CONDITIONAL SPREAD, never `key: x ?? undefined`.
 */

import type { VersionedFile } from "@galley/shared";

/** Per-file classification over the union of paths in the two trees. */
export type VersionFileStatus = "added" | "removed" | "modified" | "unchanged";

/**
 * One file's comparison entry. `baseText` is present when the path exists in
 * `base` (removed/modified/unchanged); `otherText` when it exists in `other`
 * (added/modified/unchanged). Both are attached conditionally, so an entry never
 * carries a `key: undefined` slot.
 */
export interface VersionFileDiff {
  path: string;
  status: VersionFileStatus;
  baseText?: string;
  otherText?: string;
}

/** Counts per status; `added + removed + modified + unchanged === files.length`. */
export interface VersionComparisonSummary {
  added: number;
  removed: number;
  modified: number;
  unchanged: number;
}

/** Result of comparing two version trees: sorted per-file entries + a summary. */
export interface VersionComparison {
  /** Per-file entries, sorted by `path` ascending (deterministic). */
  files: VersionFileDiff[];
  summary: VersionComparisonSummary;
}

export interface CompareOptions {
  /**
   * Include the reserved `.galley/project.json` manifest in the entries. Off by
   * default — the manifest is machine metadata (structure + path↔fileId), not
   * user content, so the user-facing diff hides it.
   */
  includeManifest?: boolean;
}

/**
 * Where the manifest can appear in a materialized tree. `materializeProject`
 * emits the relative form (`.galley/project.json`); we also accept the canonical
 * leading-slash form for defense in depth, since both are "the manifest".
 */
export const PROJECT_MANIFEST_PATHS: readonly string[] = [
  ".galley/project.json",
  "/.galley/project.json",
];

const MANIFEST_SET = new Set(PROJECT_MANIFEST_PATHS);

function isManifestPath(path: string): boolean {
  return MANIFEST_SET.has(path);
}

/** Build a `path -> text` lookup; on a duplicate path the last write wins. */
function toMap(tree: VersionedFile[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of tree) {
    if (file.path === ".galley/version.json") {
      const metadata = JSON.parse(file.text) as { schema?: string; binaries?: { path: string; mime: string; size: number; hash: string }[] };
      if (metadata.schema !== "accapo.version/v1" || !Array.isArray(metadata.binaries)) throw new Error("Invalid complete version");
      for (const binary of metadata.binaries)
        map.set(binary.path.replace(/^\/+/, ""), `Binary asset: ${binary.mime} (${binary.size} bytes)\nContent: ${binary.hash}`);
    } else map.set(file.path, file.text);
  }
  return map;
}

/**
 * Compare two materialized version trees. Pure + synchronous. Produces a
 * per-file classification over the UNION of paths, sorted by path ascending,
 * plus a summary of counts. The manifest is excluded unless `includeManifest`.
 */
export function compareVersionTrees(
  base: VersionedFile[],
  other: VersionedFile[],
  options: CompareOptions = {},
): VersionComparison {
  const includeManifest = options.includeManifest ?? false;

  const baseMap = toMap(base);
  const otherMap = toMap(other);

  const paths = new Set<string>();
  for (const path of baseMap.keys()) paths.add(path);
  for (const path of otherMap.keys()) paths.add(path);

  const files: VersionFileDiff[] = [];
  const summary: VersionComparisonSummary = { added: 0, removed: 0, modified: 0, unchanged: 0 };

  for (const path of paths) {
    if (!includeManifest && isManifestPath(path)) continue;

    const inBase = baseMap.has(path);
    const inOther = otherMap.has(path);
    const baseText = baseMap.get(path);
    const otherText = otherMap.get(path);

    let status: VersionFileStatus;
    if (inBase && !inOther) status = "removed";
    else if (!inBase && inOther) status = "added";
    else if (baseText !== otherText) status = "modified";
    else status = "unchanged";

    summary[status] += 1;

    files.push({
      path,
      status,
      ...(baseText !== undefined ? { baseText } : {}),
      ...(otherText !== undefined ? { otherText } : {}),
    });
  }

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return { files, summary };
}
