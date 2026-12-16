/** Read-only projections of saved CRDT state, independent of Git export policy. */
import { CollabProject, type ProjectSnapshot } from "@galley/collab";
import {
  isReservedProjectPath,
  isSafeProjectPath,
  type VersionedFile,
} from "@galley/shared";
import * as Y from "yjs";
import { localProjectDbName } from "./project-db-name.js";

type SavedSnapshot =
  | { ok: true; snapshot: ProjectSnapshot }
  | { ok: false; reason: string };
function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}
/** Never attach persistence, compact logs, fetch binary bytes or create an absent database. */
export async function readSavedProjectSnapshot(
  projectId: string,
  factory: IDBFactory | undefined = globalThis.indexedDB,
): Promise<SavedSnapshot> {
  if (!factory)
    return {
      ok: false,
      reason: "local project storage is unavailable in this browser",
    };
  let missing = false;
  try {
    const open = factory.open(localProjectDbName(projectId));
    open.onupgradeneeded = () => {
      missing = true;
      open.transaction?.abort();
    };
    const db = await requestResult(open);
    let updates: unknown[];
    try {
      if (!db.objectStoreNames.contains("updates"))
        return {
          ok: false,
          reason: "this project has no locally saved copy yet",
        };
      updates = await requestResult(
        db.transaction("updates", "readonly").objectStore("updates").getAll(),
      );
    } finally {
      db.close();
    }
    const doc = new Y.Doc();
    try {
      for (const update of updates) {
        if (update instanceof Uint8Array) Y.applyUpdate(doc, update);
        else if (update instanceof ArrayBuffer)
          Y.applyUpdate(doc, new Uint8Array(update));
        else throw new Error("invalid saved CRDT update");
      }
      return { ok: true, snapshot: new CollabProject(doc).snapshot() };
    } finally {
      doc.destroy();
    }
  } catch (error) {
    return {
      ok: false,
      reason: missing
        ? "this project has no locally saved copy yet"
        : `could not read the saved project (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}
/** Live document text only: no binary pointers/bytes, tombstones, hidden files or synthesized metadata. */
export async function readSavedProjectText(
  projectId: string,
): Promise<VersionedFile[] | null> {
  const saved = await readSavedProjectSnapshot(projectId);
  if (!saved.ok) return null;
  return saved.snapshot.files
    .filter(
      (file) =>
        !file.deleted &&
        isSafeProjectPath(file.path) &&
        !isReservedProjectPath(file.path) &&
        !file.path.split("/").some((part) => part.startsWith(".")),
    )
    .map((file) => ({ path: file.path.replace(/^\//, ""), text: file.text }));
}
