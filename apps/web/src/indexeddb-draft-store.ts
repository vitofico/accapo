/** Commit-aware storage using y-indexeddb's v1 updates/custom database format. */
import * as Y from "yjs";
import type {
  DraftPersistenceState,
  CommittedDraftStore,
} from "./collab-session.js";

export function openIndexeddbDraftStore(
  name: string,
  doc: Y.Doc,
  factory: IDBFactory = globalThis.indexedDB,
): CommittedDraftStore {
  const origin = {};
  const listeners = new Set<() => void>();
  let state: DraftPersistenceState = {
    hydrated: false,
    revision: Y.decodeStateVector(Y.encodeStateVector(doc)).size ? 1 : 0,
    committedRevision: 0,
    error: null,
  };
  let updates: Uint8Array[] = state.revision
    ? [Y.encodeStateAsUpdate(doc)]
    : [];
  let db: IDBDatabase | undefined;
  let destroyed = false;
  let closing = false;
  let writing = false;
  let scheduled = false;
  let writes = 0;
  let channel: BroadcastChannel | undefined;
  // Only local projects share updates across tabs. Connected caches follow
  // the relay's role and membership rules.
  const local = typeof window !== "undefined" && name.startsWith("galley-local-project-v1-");
  const reconcile = async () => {
    if (!db || !state.hydrated || closing || destroyed) return;
    const tx = db.transaction("updates", "readonly");
    const rows = tx.objectStore("updates").getAll();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Cannot read changes from another tab."));
    });
    if (destroyed || closing || !db || !rows.result.length) return;
    Y.applyUpdate(doc, Y.mergeUpdates(rows.result as Uint8Array[]), origin);
  };
  const refresh = () => { void reconcile().catch(fail); };
  if (local) {
    try {
      channel = new BroadcastChannel(name);
      channel.onmessage = ({ data }) => {
        if (!closing && state.hydrated && db && data instanceof Uint8Array) {
          try { Y.applyUpdate(doc, data, origin); } catch { refresh(); }
        } else refresh();
      };
    } catch { state.coordinationUnavailable = true; }
    if (!navigator.locks) state.coordinationUnavailable = true;
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
  }
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const fail = (error: unknown) => {
    state = {
      ...state,
      error:
        error instanceof Error ? error.message : "Local draft storage failed",
    };
    emit();
  };
  const waiters = new Set<{
    revision: number;
    resolve(): void;
    reject(error: Error): void;
  }>();
  const settle = () => {
    for (const waiter of waiters) {
      if (state.error) {
        waiters.delete(waiter);
        waiter.reject(new Error(state.error));
      } else if (state.committedRevision >= waiter.revision) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  };
  const schedule = () => {
    if (scheduled || destroyed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      drain();
    });
  };
  const drain = () => {
    if (
      destroyed ||
      writing ||
      !db ||
      !state.hydrated ||
      state.error ||
      !updates.length
    )
      return;
    writing = true;
    const revision = state.revision;
    const batch = updates;
    updates = [];
    let tx: IDBTransaction;
    try {
      tx = db.transaction("updates", "readwrite");
      const store = tx.objectStore("updates");
      // Compact atomically with a read of ALL stored updates. A full snapshot of
      // this tab alone must never replace another tab's unobserved updates.
      if (++writes >= 500) {
        const request = store.getAll();
        request.onsuccess = () => {
          const merged = new Y.Doc();
          try {
            for (const update of request.result as Uint8Array[])
              Y.applyUpdate(merged, update);
            for (const update of batch) Y.applyUpdate(merged, update);
            store.clear();
            store.add(Y.encodeStateAsUpdate(merged));
          } catch {
            tx.abort();
          } finally {
            merged.destroy();
          }
        };
        writes = 0;
      } else store.add(Y.mergeUpdates(batch));
      tx.oncomplete = () => {
        writing = false;
        state = { ...state, committedRevision: revision };
        try { channel?.postMessage(Y.mergeUpdates(batch)); } catch { /* reconcile on focus */ }
        emit();
        settle();
        schedule();
      };
      tx.onabort = tx.onerror = () => {
        if (!writing) return;
        writing = false;
        updates = [...batch, ...updates];
        fail(tx.error ?? new Error("Local draft write was aborted"));
        settle();
      };
    } catch (error) {
      writing = false;
      updates = [...batch, ...updates];
      fail(error);
      settle();
    }
  };
  const changed = (update: Uint8Array, updateOrigin: unknown) => {
    if (destroyed || closing || updateOrigin === origin) return;
    updates.push(update);
    state = { ...state, revision: state.revision + 1 };
    emit();
    schedule();
  };
  doc.on("update", changed);
  const whenSynced = new Promise<void>((resolve, reject) => {
    try {
      const request = factory.open(name, 1);
      request.onupgradeneeded = () => {
        const opened = request.result;
        if (!opened.objectStoreNames.contains("updates"))
          opened.createObjectStore("updates", { autoIncrement: true });
        if (!opened.objectStoreNames.contains("custom"))
          opened.createObjectStore("custom");
      };
      let failed = false;
      const rejectLoad = (error: unknown) => {
        if (failed) return;
        failed = true;
        fail(error);
        reject(new Error(state.error!));
      };
      request.onerror = () =>
        rejectLoad(
          request.error ?? new Error("Local draft could not be opened"),
        );
      request.onblocked = () =>
        rejectLoad(
          new Error(
            "Local draft storage is blocked by another tab. Close it and reload.",
          ),
        );
      request.onsuccess = () => {
        const opened = request.result;
        if (destroyed || closing || failed) {
          opened.close();
          rejectLoad(new Error("Local draft storage is closed"));
          return;
        }
        db = opened;
        opened.onversionchange = (event) => {
          opened.close();
          db = undefined;
          state = {...state, closed: event.newVersion === null ? "deleted" : "changed"};
          fail(
            new Error(
              "Local draft storage changed in another tab. Reload to reconnect.",
            ),
          );
          settle();
        };
        try {
          const tx = opened.transaction("updates", "readonly");
          const read = tx.objectStore("updates").getAll();
          tx.onabort = tx.onerror = () =>
            rejectLoad(
              tx.error ?? new Error("Local draft could not be loaded"),
            );
          tx.oncomplete = () => {
            if (destroyed) return;
            const restored = new Y.Doc();
            try {
              // Validate the entire log before touching live state. Corruption
              // must not leave a partly hydrated document eligible for cleanup.
              for (const update of read.result as Uint8Array[])
                Y.applyUpdate(restored, update);
              Y.applyUpdate(doc, Y.encodeStateAsUpdate(restored), origin);
              state = { ...state, hydrated: true };
              emit();
              resolve();
              schedule();
            } catch (error) {
              rejectLoad(error);
            } finally {
              restored.destroy();
            }
          };
        } catch (error) {
          rejectLoad(error);
        }
      };
    } catch (error) {
      fail(error);
      reject(error);
    }
  });
  // Consumers may subscribe before awaiting hydration; do not leak an unhandled
  // rejection when the browser denies storage during session construction.
  void whenSynced.catch(() => undefined);
  const flush = async () => {
    await whenSynced;
    if (destroyed) throw new Error("Local draft storage is closed");
    const revision = state.revision;
    if (state.error) throw new Error(state.error);
    if (state.committedRevision >= revision) return;
    await new Promise<void>((resolve, reject) => {
      waiters.add({ revision, resolve, reject });
      schedule();
    });
  };
  return {
    whenSynced,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush,
    reconcile,
    async retry() {
      if (!state.hydrated || !db)
        throw new Error(
          "Reload to retry loading this draft; export your in-memory work first.",
        );
      if (writing) return flush();
      // A full update covers edits accumulated after a failed transaction too.
      updates = [Y.encodeStateAsUpdate(doc)];
      state = { ...state, error: null, revision: state.revision + 1 };
      emit();
      schedule();
      await flush();
    },
    destroy() {
      if (closing) return;
      closing = true;
      if (local) {
        window.removeEventListener("focus", refresh);
        window.removeEventListener("pageshow", refresh);
      }
      doc.off("update", changed);
      listeners.clear();
      // Closing a tab/session is not permission to discard queued updates. IDB
      // close waits for active transactions; flush also drains the queued tail.
      void flush()
        .catch(() => undefined)
        .finally(() => {
          destroyed = true;
          channel?.close();
          db?.close();
          for (const waiter of waiters)
            waiter.reject(new Error("Local draft storage is closed"));
          waiters.clear();
        });
    },
  };
}
