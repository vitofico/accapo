import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { openIndexeddbDraftStore } from "./indexeddb-draft-store.js";

/** A controllable transaction boundary: request success is not a commit. */
function storage(initial: Uint8Array[] = []) {
  const log = [...initial];
  const pending: { commit(): void; abort(): void }[] = [];
  const db = {
    objectStoreNames: { contains: () => true },
    close() {},
    transaction(_store: string, mode: string) {
      const additions: Uint8Array[] = [];
      let clear = false;
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onabort: null as (() => void) | null,
        onerror: null as (() => void) | null,
        abort() {
          tx.error = new Error("forced abort");
          tx.onabort?.();
        },
        objectStore: () => ({
          getAll() {
            const req = {
              result: [...log],
              onsuccess: null as (() => void) | null,
            };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
          clear() {
            clear = true;
          },
          add(update: Uint8Array) {
            additions.push(update);
            return {};
          },
        }),
      };
      if (mode === "readonly") queueMicrotask(() => tx.oncomplete?.());
      else
        pending.push({
          commit() {
            if (clear) log.length = 0;
            log.push(...additions);
            tx.oncomplete?.();
          },
          abort: tx.abort,
        });
      return tx;
    },
  };
  const factory = {
    open() {
      const req = { result: db, onsuccess: null as (() => void) | null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  } as unknown as IDBFactory;
  return { factory, pending, log, db: db as unknown as IDBDatabase };
}
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("commit-aware y-indexeddb draft format", () => {
  it("applies missed commits without scheduling a write back", async () => {
    const backend = storage();
    const doc = new Y.Doc();
    const store = openIndexeddbDraftStore("draft",doc,backend.factory);
    await store.whenSynced;
    const peer = new Y.Doc();
    peer.getText("body").insert(0,"peer");
    backend.log.push(Y.encodeStateAsUpdate(peer));
    await store.reconcile!();
    await store.reconcile!();
    expect(doc.getText("body").toString()).toBe("peer");
    expect(backend.pending).toHaveLength(0);
    store.destroy();
    doc.destroy();
    peer.destroy();
  });

  it.each([null,2])("distinguishes database closure at version %s from a transient abort",async newVersion => {
    const backend = storage();
    const doc = new Y.Doc();
    const store = openIndexeddbDraftStore("draft",doc,backend.factory);
    await store.whenSynced;
    backend.db.onversionchange!({newVersion} as IDBVersionChangeEvent);
    doc.getText("text").insert(0,"recover me");
    expect(store.getState().closed).toBe(newVersion === null ? "deleted" : "changed");
    await expect(store.retry()).rejects.toThrow(/Reload/);
    expect(doc.getText("text").toString()).toBe("recover me");
    store.destroy();
    doc.destroy();
  });

  it("keeps edits pending until their transaction commits, and flush waits", async () => {
    const backend = storage();
    const doc = new Y.Doc();
    const store = openIndexeddbDraftStore("draft", doc, backend.factory);
    await store.whenSynced;
    doc.getText("text").insert(0, "first");
    await turn();
    expect(store.getState()).toMatchObject({
      revision: 1,
      committedRevision: 0,
    });
    let flushed = false;
    const barrier = store.flush().then(() => {
      flushed = true;
    });
    await turn();
    expect(flushed).toBe(false);
    backend.pending.shift()!.commit();
    await barrier;
    expect(store.getState()).toMatchObject({
      revision: 1,
      committedRevision: 1,
      error: null,
    });
    store.destroy();
    doc.destroy();
  });

  it("rejects an aborted write, then retry commits all edits accumulated since the failure", async () => {
    const backend = storage();
    const doc = new Y.Doc();
    const store = openIndexeddbDraftStore("draft", doc, backend.factory);
    await store.whenSynced;
    doc.getText("text").insert(0, "one");
    const failed = expect(store.flush()).rejects.toThrow("forced abort");
    await turn();
    backend.pending.shift()!.abort();
    await failed;
    doc.getText("text").insert(3, " two");
    expect(store.getState().error).toBe("forced abort");
    expect(store.getState().committedRevision).toBe(0);
    const retry = store.retry();
    await turn();
    backend.pending.shift()!.commit();
    await retry;
    const restored = new Y.Doc();
    for (const update of backend.log) Y.applyUpdate(restored, update);
    expect(restored.getText("text").toString()).toBe("one two");
    expect(store.getState().committedRevision).toBe(store.getState().revision);
    store.destroy();
    doc.destroy();
    restored.destroy();
  });

  it("loads legacy standard Yjs updates without duplicating them and persists a preseeded document", async () => {
    const old = new Y.Doc();
    old.getText("old").insert(0, "legacy");
    const backend = storage([Y.encodeStateAsUpdate(old)]);
    const doc = new Y.Doc();
    doc.getText("import").insert(0, "new import");
    const store = openIndexeddbDraftStore("draft", doc, backend.factory);
    await store.whenSynced;
    expect(doc.getText("old").toString()).toBe("legacy");
    const barrier = store.flush();
    await turn();
    backend.pending.shift()!.commit();
    await barrier;
    const restored = new Y.Doc();
    for (const update of backend.log) Y.applyUpdate(restored, update);
    expect(restored.getText("old").toString()).toBe("legacy");
    expect(restored.getText("import").toString()).toBe("new import");
    store.destroy();
    doc.destroy();
    old.destroy();
    restored.destroy();
  });

  it("rejects corrupt hydration without applying even the valid prefix to live state", async () => {
    const old = new Y.Doc();
    old.getText("text").insert(0, "valid prefix");
    const backend = storage([
      Y.encodeStateAsUpdate(old),
      new Uint8Array([255]),
    ]);
    const doc = new Y.Doc();
    const store = openIndexeddbDraftStore("draft", doc, backend.factory);
    await expect(store.whenSynced).rejects.toThrow();
    expect(doc.getText("text").toString()).toBe("");
    expect(store.getState().hydrated).toBe(false);
    expect(store.getState().error).not.toBeNull();
    store.destroy();
    doc.destroy();
    old.destroy();
  });

  it("drains a queued tail on session teardown rather than closing before its commit", async () => {
    const backend = storage();
    const doc = new Y.Doc();
    const store = openIndexeddbDraftStore("draft", doc, backend.factory);
    await store.whenSynced;
    doc.getText("text").insert(0, "first");
    await turn();
    doc.getText("text").insert(5, " tail");
    store.destroy();
    doc.destroy();
    backend.pending.shift()!.commit();
    await turn();
    backend.pending.shift()!.commit();
    await turn();
    const restored = new Y.Doc();
    for (const update of backend.log) Y.applyUpdate(restored, update);
    expect(restored.getText("text").toString()).toBe("first tail");
    restored.destroy();
  });
});

it("compacts the entire stored log atomically, retaining unobserved updates from another tab", async () => {
  const backend = storage();
  const doc = new Y.Doc();
  const store = openIndexeddbDraftStore("draft", doc, backend.factory);
  await store.whenSynced;
  for (let index = 0; index < 499; index++) {
    doc.getText("text").insert(doc.getText("text").length, "x");
    await Promise.resolve();
    backend.pending.shift()!.commit();
  }
  const other = new Y.Doc();
  other.getText("other-tab").insert(0, "unobserved remote work");
  backend.log.push(Y.encodeStateAsUpdate(other));
  doc.getText("text").insert(499, "last");
  const barrier = store.flush();
  await turn();
  backend.pending.shift()!.commit();
  await barrier;
  expect(backend.log).toHaveLength(1);
  const restored = new Y.Doc();
  Y.applyUpdate(restored, backend.log[0]!);
  expect(restored.getText("other-tab").toString()).toBe(
    "unobserved remote work",
  );
  expect(restored.getText("text").length).toBe(503);
  store.destroy();
  doc.destroy();
  other.destroy();
  restored.destroy();
});
