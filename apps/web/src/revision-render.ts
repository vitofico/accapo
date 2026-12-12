import { PROJECT_MANIFEST_PATH, sha256Hex } from "@galley/collab";
import type { ProjectBinaryFile, Version, VersionStore } from "@galley/shared";
import { initCompiler } from "./compiler-assets.js";
import { completeVersion } from "./complete-version.js";
import { sourceFiles, type Revision } from "./revision-links.js";

export interface RevisionHistory {
  projectId: Version["projectId"];
  store: Pick<VersionStore, "listVersions" | "getVersionTree">;
  getAsset: (hash: string) => Promise<Uint8Array | undefined>;
}

/** Never use the active preview for a historical page number. A missing asset,
 * manifest, or source map still leaves exact text locators available. */
export async function renderRevision(
  history: RevisionHistory,
  version: Version,
  signal: AbortSignal,
): Promise<Revision> {
  if (version.projectId !== history.projectId)
    throw new Error("Choose a version of this project.");
  const tree = await history.store.getVersionTree(version.id);
  if (!tree) throw new Error("Named version unavailable.");
  const revision: Revision = { name: version.name, files: tree };
  const files = sourceFiles(tree);
  const manifest = tree.filter((file) => file.path === PROJECT_MANIFEST_PATH);
  if (manifest.length !== 1) return revision;
  try {
    const { main } = JSON.parse(manifest[0]!.text) as { main?: string };
    if (!main || !files.some((file) => file.path === main)) return revision;
    const binaryFiles: ProjectBinaryFile[] = [];
    for (const asset of completeVersion(tree)?.binaries ?? []) {
      if (signal.aborted) return revision;
      const bytes = await history.getAsset(asset.hash);
      if (
        !bytes ||
        bytes.length !== asset.size ||
        (await sha256Hex(bytes)) !== asset.hash
      )
        return revision;
      binaryFiles.push({ path: asset.path, bytes });
    }
    if (signal.aborted) return revision;
    const worker = await initCompiler("local");
    if (signal.aborted) {
      worker.dispose();
      return revision;
    }
    const dispose = () => worker.dispose();
    signal.addEventListener("abort", dispose, { once: true });
    try {
      if (signal.aborted) return revision;
      const result = await worker.render(
        { kind: "project", main, files, binaryFiles },
        { sourceMap: true },
      );
      if (result.ok && result.sourceMap) revision.map = result.sourceMap;
    } finally {
      signal.removeEventListener("abort", dispose);
      if (!signal.aborted) dispose();
    }
  } catch {
    /* Missing pages are labelled explicitly in the response. */
  }
  return revision;
}
