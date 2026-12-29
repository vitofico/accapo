import { completeVersion } from "./complete-version.js";
import { IdbVersionStore } from "./idb-version-store.js";
import { restoreCollaboration } from "./portable-collaboration.js";
import type { PortableHistory } from "./project-backup.js";
import { authorOrigin, CollabProject, PORTABLE_WORKBENCH_PATH, registerAuthor } from "@galley/collab";
import { createIndexeddbDraftStore, type DraftStoreFactory } from "./collab-session.js";
import { mintProjectId } from "./create-library-project.js";
import { localProjectDbName } from "./project-db-name.js";
import { deleteProjectDatabase } from "./project-deletion.js";
import { navigate } from "./router.js";
import { libraryOwnerScope } from "./library-activity.js";
import { loadLocalProfile } from "./local-profile.js";
import type { LatexProjectReport, ProjectTextFile } from "@galley/agent";
import { toSafeProjectFiles } from "./components/import-project.js";
import {
  normalizeImportedBinaries,
  type ImportedBinary,
  type PendingBinaryPointer,
} from "./binary-files.js";
import {
  PersistentBlobStore,
  IndexeddbBlobBackend,
  blobDbName,
} from "./idb-blob-store.js";
import { createProject, projectNameFromZipFilename, type CreateProjectSeed } from "./project-create.js";
/**
 * Create a new project from the converted `files` (+ any recorded binaries) and
 * navigate to `/p/<id>`. Returns `false` when nothing safe survives the VFS gate
 * (so the caller keeps its review panel open); `true` once the new project is
 * created and navigation has fired.
 */
export async function importProjectFromZip(
  files: ProjectTextFile[],
  report: LatexProjectReport,
  filename: string,
  mainPath: string | null,
  binaries: ImportedBinary[],
  portableHistory?: PortableHistory,
): Promise<boolean> {
  // Gate the FINAL (`/`-rooted) paths through the project VFS predicate the
  // version stores enforce: importLatexProject rewrites paths (.tex→.typ), so a
  // path that passed the zip-reader's input gate can still be VFS-unsafe (control
  // chars, the reserved `/.galley` namespace). Drop those rather than poison the
  // new project. The dropped paths are surfaced at REVIEW time before Accept.
  const { kept } = toSafeProjectFiles(files, report);
  const ordinary = kept.filter((f) => f.path !== `/${PORTABLE_WORKBENCH_PATH}` && f.path !== "/.galley/instructions");
  if (ordinary.length === 0) return false;
  // Preserve the entrypoint shown in review, provided it survived the VFS gate.
  // Outcomes are alphabetically sorted and do not identify the main document.
  const preferredMain =
    ordinary.find((f) => f.path === mainPath)?.path ??
    ordinary.find((f) => f.path.toLowerCase().endsWith(".typ"))?.path ??
    ordinary[0]!.path;

  await createProjectWithBinaries(
    {
      kind: "import",
      files: kept.map((f) => ({ path: f.path, text: f.text })),
      mainPath: preferredMain,
      demoHistory: false,
      name: projectNameFromZipFilename(filename),
      ...(portableHistory ? { portableHistory } : {}),
    },
    normalizeImportedBinaries(binaries),
  );
  return true;
}

/**
 * A project is visible only once its document can be reopened without this tab.
 * One Yjs transaction holds the text, main entry and asset pointers. Bytes are
 * staged first, but the reviewed import grants sharing only after draft commit.
 */
export async function persistReviewedProject(
  id: string,
  seed: CreateProjectSeed,
  binaries: readonly ImportedBinary[],
  blobs: Pick<PersistentBlobStore, "put" | "markServable">,
  openDraft: DraftStoreFactory = createIndexeddbDraftStore,
): Promise<void> {
  const project = new CollabProject();
  const draft = openDraft(localProjectDbName(id), project.doc);
  try {
    await draft.whenSynced;
    if (!draft.flush) throw new Error("Cannot confirm local storage for this import.");
    const pointers: PendingBinaryPointer[] = [];
    for (const { path, bytes } of binaries) {
      const asset = await blobs.put(bytes, { filename: path });
      pointers.push({ path, asset });
    }
    for (const blob of seed.portableHistory?.blobs ?? []) {
      const stored = await blobs.put(blob.bytes);
      if (stored.hash !== blob.hash) throw new Error("Historic asset integrity mismatch");
    }
    const author = { kind: "human", userId: project.doc.clientID.toString() } as const;
    project.doc.transact(() => {
      if (!project.seedIfPristine(seed.files, seed.mainPath, author)) {
        throw new Error("Cannot import into an existing or empty project.");
      }
      registerAuthor(project, author);
      for (const { path, asset } of pointers) project.createBinary(path, asset, author);
      // Historic-only pointers are tombstoned immediately. They protect the
      // deduplicated bytes from orphan GC without adding files to the live tree.
      const protectedHashes = new Set(pointers.map(({ asset }) => asset.hash));
      for (const version of seed.portableHistory?.versions ?? []) {
        for (const file of completeVersion(version.tree)?.binaries ?? []) {
          if (protectedHashes.has(file.hash)) continue;
          const fileId = project.createBinary(file.path, { type: "binary", hash: file.hash, size: file.size, mime: file.mime }, author);
          project.deleteBinary(fileId, author);
          protectedHashes.add(file.hash);
        }
      }
    }, authorOrigin(author));
    if (seed.portableHistory?.collaboration)
      await restoreCollaboration(project, seed.portableHistory.collaboration);
    await draft.flush();
    const store = new IdbVersionStore();
    for (const version of seed.portableHistory?.versions ?? []) {
      await store.createVersion(id, { name: version.name,
        ...(version.message === undefined ? {} : { message: version.message }),
        ...(version.contributors === undefined ? {} : { contributors: version.contributors }),
      }, version.tree, version.createdAt);
    }
    for (const { asset } of pointers) await blobs.markServable(asset.hash);
    for (const blob of seed.portableHistory?.blobs ?? []) await blobs.markServable(blob.hash);
  } finally {
    draft.destroy();
    project.doc.destroy();
  }
}

/** Bind a reviewed local copy to both the account and browser profile. */
export function projectProfileGuard(userId = loadLocalProfile().userId) {
  const scope = libraryOwnerScope();
  return () => {
    if (!scope || scope !== libraryOwnerScope() || userId !== loadLocalProfile().userId)
      throw Error("The current profile changed. Reopen Projects.");
  };
}

export async function createProjectWithBinaries(
  seed: CreateProjectSeed,
  binaries: ImportedBinary[],
  prepare?: (id:string)=>void,
  beforeRegister?: () => void,
): Promise<void> {
  const id = mintProjectId();
  prepare?.(id);
  const backend = new IndexeddbBlobBackend(blobDbName(id));
  let registered = false;
  try {
    try {
      await persistReviewedProject(id, seed, binaries, new PersistentBlobStore(backend));
    } finally {
      await backend.close();
    }
    // Staging files can outlast the browser profile that approved the copy.
    beforeRegister?.();
    await createProject(seed, {
      newId: () => id,
      navigate: (href) => {
        registered = true;
        navigate(href);
      },
    });
  } catch (error) {
    // No screen lists an unregistered project, so nobody could delete its data later.
    if (!registered) await discardStagedProject(id);
    throw error;
  }
}

async function discardStagedProject(id: string): Promise<void> {
  // Best effort: the caller reports why the project could not be created.
  await Promise.allSettled([
    deleteProjectDatabase(localProjectDbName(id)),
    deleteProjectDatabase(blobDbName(id)),
    new IdbVersionStore().deleteProjectVersions(id),
  ]);
}
