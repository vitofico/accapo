import { isSafeProjectPath, type ProjectInput } from "@galley/shared";
import { libraryOwnerScope } from "./library-activity.js";

export function shelfPath(path: string) {
  return (
    isSafeProjectPath(path) &&
    !path.split("/").some((part) => part.startsWith("."))
  );
}
export function templateCopy(
  source: ProjectInput,
  paths: Set<string>,
  main: string,
): ProjectInput {
  const keep = (path: string) => paths.has(path) && shelfPath(path);
  const files = source.files
    .filter((f) => keep(f.path))
    .map((f) => ({
      path: f.path,
      text: f.path === source.main ? main : f.text,
    }));
  if (!files.some((f) => f.path === source.main))
    throw Error("Select the main source.");
  return {
    kind: "project",
    main: source.main,
    files,
    binaryFiles:
      source.binaryFiles
        ?.filter((f) => keep(f.path))
        .map((f) => ({ path: f.path, bytes: f.bytes })) ?? [],
  };
}
// Separate stores per profile. Keys are read without materialising asset bytes.
export async function shelf<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const scope = libraryOwnerScope();
  if (!scope) throw Error("Profile unavailable.");
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("accapo.private.templates." + scope, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("templates");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("templates", mode);
      const req = operation(tx.objectStore("templates"));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
