/** A temporary choice shadows an existing remembered connection until reload.
 * Never remove an older connection merely because the user chose a temporary one. */
const temporary = new Map<string, string>();
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type ConnectionResult =
  | { ok: true; scope: "memory" | "device" | "removed" }
  | { ok: false; reason: "unavailable" | "unconfirmed" };

export function isTemporaryConnection(key: string) {
  return temporary.has(key);
}
export function readConnection(key: string, store: Store | null) {
  return temporary.get(key) ?? store?.getItem(key) ?? null;
}
export function writeConnection(
  key: string,
  value: string | null,
  store: Store | null,
  remember = true,
): ConnectionResult {
  if (value !== null && !remember) {
    temporary.set(key, value);
    return { ok: true, scope: "memory" };
  }
  if (value === null) temporary.delete(key);
  if (!store) return { ok: false, reason: "unavailable" };
  try {
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
    if (store.getItem(key) !== value)
      return { ok: false, reason: "unconfirmed" };
    temporary.delete(key);
    return { ok: true, scope: value === null ? "removed" : "device" };
  } catch {
    return { ok: false, reason: "unconfirmed" };
  }
}

/** Only connection records. Keep projects, settings, history and sync state intact. */
export function forgetConnections(
  keys: string[],
  prefix: string,
  store?: Storage,
): boolean {
  const selected = (key: string) =>
    keys.includes(key) || key.startsWith(prefix);
  for (const key of temporary.keys()) if (selected(key)) temporary.delete(key);
  try {
    const storage = store ?? globalThis.localStorage;
    if (!storage) return false;
    const entries = new Set(keys);
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && selected(key)) entries.add(key);
    }
    let complete = true;
    for (const key of entries)
      if (!writeConnection(key, null, storage).ok) complete = false;
    return complete;
  } catch {
    return false;
  }
}
