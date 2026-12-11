import { CollabProject, writeUstar } from "@galley/collab";
import * as Y from "yjs";
import type { Project } from "@galley/shared";
import { IdbVersionStore } from "./idb-version-store.js";
import {
  createIndexeddbDraftStore,
  type DraftStoreFactory,
} from "./collab-session.js";
import { localProjectDbName } from "./project-db-name.js";
import { blobDbName, IndexeddbBlobBackend } from "./idb-blob-store.js";
import {
  liveProjectSessions,
  type LiveProjectDraft,
} from "./project-live-sessions.js";
import { buildRecoveryBackup, type PortableVersion } from "./project-backup.js";
export interface DeviceExportReceipt {
  schema: "accapo.device-export/v1";
  createdAt: number;
  scope: "projects visible in this browser profile";
  completed: {
    projectId: string;
    name: string;
    archive: string;
    liveRevisions?: string[];
  }[];
  failed: { projectId: string; name: string; error: string }[];
  serverExport: "not requested";
  accountClosure: "not requested";
}
interface DeviceProjectExportDeps {
  sessions?: () => readonly LiveProjectDraft[];
  openDraft?: DraftStoreFactory;
  openBlobs?: () => Pick<IndexeddbBlobBackend, "get" | "close">;
  history?: () => Promise<PortableVersion[]>;
}
interface PreparedDeviceProject {
  bytes: Uint8Array;
  liveRevisions: string[];
  assertCurrent(): void;
}

/** A frozen union of committed state and every cached live draft in this tab. */
export async function prepareDeviceProjectExport(
  project: Project,
  deps: DeviceProjectExportDeps = {},
): Promise<PreparedDeviceProject> {
  const getSessions = deps.sessions ?? (() => liveProjectSessions(project.id));
  const sessions = [...getSessions()];
  const doc = new CollabProject();
  const draft = (deps.openDraft ?? createIndexeddbDraftStore)(
    localProjectDbName(project.id),
    doc.doc,
  );
  const blobs =
    deps.openBlobs?.() ?? new IndexeddbBlobBackend(blobDbName(project.id));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let detached = false;
  try {
    await Promise.race([
      Promise.all([
        draft.whenSynced,
        ...sessions.map(async (session) => {
          await session.whenReady;
          await session.persistence?.whenSynced;
          if (
            session.persistence?.getState &&
            !session.persistence.getState().hydrated
          )
            throw new Error(
              "An open draft has not loaded its stored history. Export it separately before claiming a complete device backup.",
            );
        }),
      ]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                "Local draft did not finish loading. Open it and retry.",
              ),
            ),
          10_000,
        );
      }),
    ]);
    // Detach the scratch store BEFORE merging memory-only updates: export must
    // neither retry failed writes nor mutate/destroy the user's retained sessions.
    draft.destroy();
    detached = true;
    const liveRevisions = sessions.map((session) => session.project.revision());
    for (const session of sessions)
      Y.applyUpdate(doc.doc, Y.encodeStateAsUpdate(session.project.doc));
    const assertCurrent = () => {
      const current = getSessions();
      if (
        current.length !== sessions.length ||
        sessions.some(
          (session, index) =>
            !current.includes(session) ||
            session.project.revision() !== liveRevisions[index],
        )
      )
        throw new Error(
          "This project changed while its device backup was being prepared. Keep it open and retry the export.",
        );
    };
    const history = deps.history
      ? await deps.history()
      : await (async () => {
          const versions = new IdbVersionStore();
          const result: PortableVersion[] = [];
          for (const version of await versions.listVersionMetadata(
            project.id,
          )) {
            const tree = await versions.getVersionTree(version.id);
            if (!tree)
              throw new Error(
                `Saved version “${version.name}” is missing its tree`,
              );
            result.push({
              name: version.name,
              tree,
              ...(version.message === undefined
                ? {}
                : { message: version.message }),
              ...(version.contributors === undefined
                ? {}
                : { contributors: version.contributors }),
              ...(version.createdAt === undefined
                ? {}
                : { createdAt: version.createdAt }),
            });
          }
          return result;
        })();
    const result = await buildRecoveryBackup(
      doc.snapshot(),
      (hash) => blobs.get(hash),
      history,
    );
    if (result.missing.length)
      throw new Error(
        `Missing assets: ${result.missing.join(", ")}. Open the project and complete its backup.`,
      );
    assertCurrent();
    return { bytes: result.bytes, liveRevisions, assertCurrent };
  } finally {
    clearTimeout(timer);
    if (!detached) draft.destroy();
    doc.destroy();
    await blobs.close();
  }
}
export async function exportDeviceProject(
  project: Project,
): Promise<Uint8Array> {
  return (await prepareDeviceProjectExport(project)).bytes;
}
/** Export is explicit and keeps a per-project failure receipt; no data is removed. */
export async function buildDeviceDataExport(
  projects: readonly Project[],
  options: {
    exportProject?: (project: Project) => Promise<Uint8Array>;
    prepareProject?: (project: Project) => Promise<PreparedDeviceProject>;
    progress?: (complete: number, total: number) => void;
  } = {},
): Promise<{ bytes: Uint8Array; receipt: DeviceExportReceipt }> {
  const receipt: DeviceExportReceipt = {
    schema: "accapo.device-export/v1",
    createdAt: Date.now(),
    scope: "projects visible in this browser profile",
    completed: [],
    failed: [],
    serverExport: "not requested",
    accountClosure: "not requested",
  };
  const files: { type: "file"; path: string; bytes: Uint8Array }[] = [];
  let size = 0;
  const proofs = new Map<string, PreparedDeviceProject>();
  for (const [index, project] of projects.entries()) {
    try {
      const prepared = options.exportProject
        ? null
        : await (options.prepareProject ?? prepareDeviceProjectExport)(project);
      const bytes = prepared
        ? prepared.bytes
        : await options.exportProject!(project);
      if (size + bytes.length > 256 * 1024 * 1024)
        throw new Error(
          "Device export reached 256 MiB. Export this project separately from its editor.",
        );
      const archive = `projects/${index + 1}.tar`;
      files.push({ type: "file", path: archive, bytes });
      size += bytes.length;
      receipt.completed.push({
        projectId: project.id,
        name: project.name,
        archive,
        ...(prepared ? { liveRevisions: prepared.liveRevisions } : {}),
      });
      if (prepared) proofs.set(project.id, prepared);
    } catch (error) {
      receipt.failed.push({
        projectId: project.id,
        name: project.name,
        error: error instanceof Error ? error.message : "Export failed",
      });
    }
    options.progress?.(index + 1, projects.length);
  }
  // A project may change after its archive finishes while later projects export.
  // Recheck synchronously before writing the receipt and exclude stale archives.
  for (const completed of [...receipt.completed]) {
    try {
      proofs.get(completed.projectId)?.assertCurrent();
    } catch (error) {
      receipt.completed = receipt.completed.filter(
        (entry) => entry !== completed,
      );
      const index = files.findIndex((file) => file.path === completed.archive);
      if (index >= 0) files.splice(index, 1);
      receipt.failed.push({
        projectId: completed.projectId,
        name: completed.name,
        error:
          error instanceof Error
            ? error.message
            : "Draft changed during export",
      });
    }
  }
  files.push({
    type: "file",
    path: "receipt.json",
    bytes: new TextEncoder().encode(JSON.stringify(receipt, null, 2)),
  });
  return { bytes: writeUstar(files), receipt };
}
