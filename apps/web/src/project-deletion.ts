import { blobDbName } from "./idb-blob-store.js";
import { localProjectDbName } from "./project-db-name.js";
import { IdbVersionStore } from "./idb-version-store.js";

export const PENDING_DELETION_KEY = "galley.project-deletions.v1";
interface DeletionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export function pendingProjectDeletions(
  storage: DeletionStorage = localStorage,
): string[] {
  try {
    const ids: unknown = JSON.parse(
      storage.getItem(PENDING_DELETION_KEY) ?? "[]",
    );
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}
function journal(id: string, pending: boolean, storage: DeletionStorage) {
  const ids = new Set(pendingProjectDeletions(storage));
  if (pending) ids.add(id);
  else ids.delete(id);
  storage.setItem(PENDING_DELETION_KEY, JSON.stringify([...ids]));
}
export function deleteProjectDatabase(
  name: string,
  factory: IDBFactory = indexedDB,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error("Could not remove project storage"));
    request.onblocked = () =>
      reject(
        new Error(
          "Permanent deletion is pending. Close other tabs with this project, then retry Delete permanently. The project entry is kept until cleanup finishes.",
        ),
      );
  });
}
/** Explicit deletion only. A durable journal and retained registry entry make retries safe. */
export async function removeProjectLocalData(
  id: string,
  options: {
    factory?: IDBFactory;
    storage?: DeletionStorage;
    deleteVersions?: (id: string) => Promise<void>;
  } = {},
): Promise<void> {
  const storage = options.storage ?? localStorage;
  journal(id, true, storage);
  // Delete the draft first. A blocked live editor prevents touching its history/assets.
  await deleteProjectDatabase(localProjectDbName(id), options.factory);
  await deleteProjectDatabase(blobDbName(id), options.factory);
  await (
    options.deleteVersions ??
    ((projectId) => new IdbVersionStore().deleteProjectVersions(projectId))
  )(id);
  storage.setItem(`galley.copy.confirmed.${id}`, "");
  storage.setItem(`galley.seed.${id}`, "");
  journal(id, false, storage);
}
