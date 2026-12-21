import {
  isReservedProjectPath,
  type Project,
  type ProjectInput,
} from "@galley/shared";
import {
  buildDeviceDataExport,
  prepareDeviceProjectExport,
} from "./account-device-data.js";
import { downloadBytes } from "./download.js";
import { IdbProjectStore } from "./idb-project-store.js";
import { loadLocalProfile } from "./local-profile.js";
import { deletionIntent } from "./project-deletion.js";
import {
  createProjectWithBinaries,
  projectProfileGuard,
} from "./import-create.js";
import { keepRecoveredProjectLocal } from "./server-copy.js";
import {
  readNativeProjectTar,
  prepareProjectImport,
} from "./components/native-project-import.js";
import { MAX_PROJECT_NAME_LENGTH } from "./create-library-project.js";

export type ProjectAction =
  | "duplicate"
  | "export"
  | "template"
  | "details"
  | "history"
  | "share";

// Check the current registry, not just the project supplied by the open menu.
// Do not use ownership of a device copy as authority over a shared workspace.
export async function assertLibraryOwner(
  project: Project,
  userId: string,
  store: Pick<
    IdbProjectStore,
    "getProject" | "getMembership"
  > = new IdbProjectStore(),
) {
  const current = await store.getProject(project.id);
  if (
    !current ||
    current.ownerGroupId ||
    current.ownerId !== userId ||
    (await store.getMembership(project.id, userId)) !== "owner" ||
    deletionIntent(project.id)
  ) {
    throw new Error("This action requires an available personal project.");
  }
}

export function duplicateName(name: string) {
  const suffix = " (copy)";
  return (
    name.slice(0, MAX_PROJECT_NAME_LENGTH - suffix.length).trimEnd() + suffix
  );
}

/** Preserve native sources and assets verbatim. Exclude internal workbench data
 * and instructions so a duplicate never inherits another project's AI config. */
export function libraryProjectSource(archive: Uint8Array): ProjectInput {
  const tree = prepareProjectImport(readNativeProjectTar(archive), true);
  if (!tree.mainPath)
    throw new Error("Open this project and choose a main file first.");
  return {
    kind: "project",
    main: tree.mainPath,
    files: tree.files
      .filter((f) => !isReservedProjectPath(f.path))
      .map(({ path, text }) => ({ path, text })),
    binaryFiles: tree.binaryFiles,
  };
}

export async function loadLibrarySource(
  project: Project,
  userId: string,
): Promise<ProjectInput> {
  const assertProfile = projectProfileGuard(userId);
  await assertLibraryOwner(project, userId);
  // Use the same frozen union of committed data and live drafts as a backup.
  // Missing bytes or mismatched hashes fail closed before creating anything.
  const snapshot = await prepareDeviceProjectExport(project, {
    history: async () => [],
  });
  const source = libraryProjectSource(snapshot.bytes);
  await assertLibraryOwner(project, userId);
  assertProfile();
  snapshot.assertCurrent();
  return source;
}

export async function duplicateLibraryProject(
  project: Project,
  userId: string,
  name: string,
) {
  const assertProfile = projectProfileGuard(userId);
  const source = await loadLibrarySource(project, userId);
  assertProfile();
  await createProjectWithBinaries(
    {
      name: name.trim(),
      kind: "import",
      mainPath: source.main,
      files: source.files,
      demoHistory: false,
    },
    source.binaryFiles ?? [],
    keepRecoveredProjectLocal,
    assertProfile,
  );
}

export async function exportLibraryProjects(
  projects: Project[],
): Promise<void> {
  if (!projects.length) throw Error("Select at least one project.");
  const userId = loadLocalProfile().userId;
  const assertProfile = projectProfileGuard(userId);
  const store = new IdbProjectStore();
  const verify = async () => {
    for (const project of projects)
      await assertLibraryOwner(project, userId, store);
    assertProfile();
  };
  await verify();
  if (projects.length === 1) {
    const project = projects[0]!;
    const backup = await prepareDeviceProjectExport(project);
    await verify();
    backup.assertCurrent();
    const filename =
      project.name
        .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-")
        .replace(/^[.-]+|[.-]+$/g, "") || "project";
    downloadBytes(backup.bytes, filename + "-backup.tar");
    return;
  }
  const checks: (() => void)[] = [];
  const { bytes, receipt } = await buildDeviceDataExport(projects, {
    prepareProject: async (project) => {
      const prepared = await prepareDeviceProjectExport(project);
      checks.push(prepared.assertCurrent);
      return prepared;
    },
  });
  if (receipt.failed.length)
    throw Error(
      `Could not back up ${receipt.failed[0]!.name}. ${receipt.failed[0]!.error} No archive downloaded.`,
    );
  await verify();
  // A live draft may change during the final asynchronous membership checks.
  for (const assertCurrent of checks) assertCurrent();
  downloadBytes(bytes, "accapo-projects.tar");
}
