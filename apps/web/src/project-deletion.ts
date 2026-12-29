import { blobDbName } from "./idb-blob-store.js";
import { localProjectDbName } from "./project-db-name.js";
import { IdbVersionStore } from "./idb-version-store.js";

export const PENDING_DELETION_KEY = "galley.project-deletions.v1";
interface DeletionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export function pendingProjectDeletions(
  storage?: DeletionStorage,
): string[] {
  try {
    const ids: unknown = JSON.parse(
      (storage ?? localStorage).getItem(PENDING_DELETION_KEY) ?? "[]",
    );
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}
export function journalAvailable(): boolean {
  try {
    const key = PENDING_DELETION_KEY + ".probe";
    localStorage.setItem(key,"1");
    localStorage.removeItem(key);
    return true;
  } catch {return false;}
}
export interface DeletionIntent {
  remote:boolean;
  phase:"confirmed" | "local" | "registry";
  targets?: {sharing:boolean; replica:boolean; account?:string};
}
/** A resumed deletion cannot silently narrow its scope after a configuration
 * change, or apply the original deletion to a different signed-in account. */
export async function finishRemoteDeletion(
  intent:DeletionIntent,
  id:string,
  account:string|undefined,
  sharing:((id:string)=>Promise<string|null>)|undefined,
  replica:((id:string)=>Promise<string|null>)|undefined,
) {
  if (!intent.remote || intent.phase !== "confirmed") return;
  const targets = intent.targets;
  if (!targets || (!targets.sharing && !targets.replica) || targets.account !== account ||
      (targets.sharing && !sharing) || (targets.replica && !replica))
    throw new Error("Project kept. Resume deletion with the original account and enabled services.");
  for (const action of [targets.sharing && sharing, targets.replica && replica]) {
    if (!action) continue;
    const error = await action(id);
    if (error !== null) throw new Error(error);
  }
}
const progressKey = (id:string) => PENDING_DELETION_KEY + "." + id;
export function deletionIntent(id:string, storage?:DeletionStorage): DeletionIntent | undefined {
  try {
    const s = storage ?? localStorage;
    if (!pendingProjectDeletions(s).includes(id)) return;
    const row = JSON.parse(s.getItem(progressKey(id)) ?? "null") as DeletionIntent | null;
    if (row && typeof row.remote === "boolean" && ["confirmed","local","registry"].includes(row.phase)) return row;
    // Legacy journals started after remote cleanup.
    return {remote:false, phase:"local"};
  } catch {return;}
}
export function recordDeletion(id:string, intent:DeletionIntent, storage:DeletionStorage=localStorage) {
  const existing = deletionIntent(id,storage);
  if (existing && (existing.remote !== intent.remote || JSON.stringify(existing.targets) !== JSON.stringify(intent.targets)))
    throw new Error("Resume the existing deletion first.");
  storage.setItem(progressKey(id), JSON.stringify(intent));
  journal(id,true,storage);
}
export function finishDeletion(id:string, storage:DeletionStorage=localStorage) {
  journal(id,false,storage);
  storage.removeItem(progressKey(id));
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
    storage?: DeletionStorage & Pick<Storage, "key" | "length">;
    deleteVersions?: (id: string) => Promise<void>;
    awaitRegistry?: boolean;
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
  // Chats, seeds and other settings of this project all end in its id. The
  // journal's own entry stays until the deletion finishes.
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys)
    if (key?.startsWith("galley.") && key.endsWith(`.${id}`) && key !== progressKey(id))
      storage.removeItem(key);
  if (!options.awaitRegistry) finishDeletion(id, storage);
}
