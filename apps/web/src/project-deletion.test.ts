import { expect, it } from "vitest";
import {
  removeProjectLocalData,
  pendingProjectDeletions,
  PENDING_DELETION_KEY,
} from "./project-deletion.js";
import { IdbVersionStore } from "./idb-version-store.js";
import { InMemoryKeyValueBackend } from "./idb-project-store.js";
it("retains a resumable journal when another tab blocks removal, then removes all selected stores", async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  };
  values.set("galley.agentSessions.other-p", "{}");
  values.set("galley.agentSessions.p", "{}");
  values.set("galley.copy.confirmed.p", "{}");
  values.set("galley.copy.changed.p", "1");
  values.set("galley.seed.p", "{}");
  const removed: string[] = [];
  let blocked = true;
  let versions = 0;
  const factory = {
    deleteDatabase: (name: string) => {
      const request = {
        onsuccess: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      queueMicrotask(() => {
        if (blocked) request.onblocked?.();
        else {
          removed.push(name);
          request.onsuccess?.();
        }
      });
      return request;
    },
  } as unknown as IDBFactory;
  const options = {
    factory,
    storage,
    deleteVersions: async () => {
      versions++;
    },
  };
  await expect(removeProjectLocalData("p", options)).rejects.toThrow(
    "Close other tabs",
  );
  expect(pendingProjectDeletions(storage)).toEqual(["p"]);
  expect(versions).toBe(0);
  blocked = false;
  await removeProjectLocalData("p", options);
  expect(removed).toEqual(["galley-local-project-v1-p", "galley.blobs.p"]);
  expect(versions).toBe(1);
  expect(pendingProjectDeletions(storage)).toEqual([]);
  expect([...values.keys()]).toEqual(["galley.agentSessions.other-p", PENDING_DELETION_KEY]);
});
it("purges only the selected project's history, including trees", async () => {
  const backend = new InMemoryKeyValueBackend();
  let id = 0;
  const store = new IdbVersionStore({ backend, newId: () => `v${id++}` });
  const selected = await store.createVersion("selected", { name: "old" }, [
    { path: "/main.typ", text: "old" },
  ]);
  const other = await store.createVersion("other", { name: "keep" }, []);
  await store.deleteProjectVersions("selected");
  expect(await store.listVersions("selected")).toEqual([]);
  expect(await store.getVersionTree(selected.id)).toBeNull();
  expect(await store.getVersionTree(other.id)).toEqual([]);
});
