/** Local transaction watermarks and server confirmation are independent guarantees. */
import { useEffect, useState } from "react";
import type { DraftPersistenceState, DraftStore } from "./collab-session.js";

export type SaveState = "saving" | "saved" | "offline" | "at-risk" | "server";

export interface SaveStateInputs {
  online: boolean;
  synced: boolean;
  writing: boolean;
  persistenceFailed?: boolean;
  shared?: boolean;
  /** True only for a durable confirmation of the current document revision. */
  serverConfirmed?: boolean;
}

export function computeSaveState(inputs: SaveStateInputs): SaveState {
  if (inputs.persistenceFailed) return inputs.serverConfirmed ? "server" : "at-risk";
  if (!inputs.synced || inputs.writing) return "saving";
  if (!inputs.online && inputs.shared) return "offline";
  return "saved";
}

export interface SaveStateTarget {
  whenSynced?: Promise<unknown>;
  whenPersisted?: Promise<unknown>;
  onChange?: (cb: () => void) => () => void;
  persistence?: DraftStore;
}

export interface UseSaveStateOptions {
  /** Retained for callers; elapsed time never acknowledges a write. */
  debounceMs?: number;
  shared?: boolean;
  serverConfirmed?: boolean;
}

export function useSaveStateDetails(
  target: SaveStateTarget | null | undefined,
  options: UseSaveStateOptions = {},
): { saveState: SaveState; persistence: DraftPersistenceState | null } {
  const [synced, setSynced] = useState(target?.whenSynced === undefined);
  const [persistenceFailed, setPersistenceFailed] = useState(false);
  const [legacyWriting, setLegacyWriting] = useState(false);
  const [persistence, setPersistence] = useState<DraftPersistenceState | null>(
    () => target?.persistence?.getState?.() ?? null,
  );
  const [online, setOnline] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setSynced(target?.whenSynced === undefined);
    setPersistenceFailed(false);
    setLegacyWriting(false);
    void target?.whenSynced?.then(
      () => { if (!cancelled) setSynced(true); },
      () => { if (!cancelled) { setSynced(true); setPersistenceFailed(true); } },
    );
    void target?.whenPersisted?.catch(() => {
      if (!cancelled) setPersistenceFailed(true);
    });
    const store = target?.persistence;
    const update = () => setPersistence(store?.getState?.() ?? null);
    update();
    const unsubscribe = store?.subscribe?.(update);
    // Legacy injected adapters have no commit signal. An edit remains pending
    // rather than being called saved merely because a timer elapsed.
    const offChange = !store?.getState
      ? target?.onChange?.(() => setLegacyWriting(true))
      : undefined;
    return () => { cancelled = true; unsubscribe?.(); offChange?.(); };
  }, [target]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setOnline(typeof navigator === "undefined" || navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  return {
    saveState: computeSaveState({
      online,
      synced: persistence?.hydrated ?? synced,
      writing: persistence ? persistence.revision > persistence.committedRevision : legacyWriting,
      persistenceFailed: persistence ? persistence.error !== null : persistenceFailed,
      shared: options.shared ?? false,
      serverConfirmed: options.serverConfirmed ?? false,
    }),
    persistence,
  };
}

export function useSaveState(
  target: SaveStateTarget | null | undefined,
  options: UseSaveStateOptions = {},
): SaveState {
  return useSaveStateDetails(target, options).saveState;
}

export function saveStateLabel(state: SaveState): string {
  switch (state) {
    case "saving": return "Saving…";
    case "offline": return "Offline";
    case "saved": return "Saved";
    case "at-risk": return "Not saved";
    case "server": return "Saved on server";
  }
}
