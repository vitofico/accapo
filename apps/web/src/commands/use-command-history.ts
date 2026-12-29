import { useState } from "react";
import { prioritize, type Preferences } from "./authoring.js";
import { isAvailable, type Command } from "./registry.js";

const key = "accapo.commandHistory.v1";

function load(fallback: Preferences = { pinned: [], recent: [] }): Preferences {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return fallback;
    const value = JSON.parse(stored);
    const ids = (v: unknown) =>
      Array.isArray(v) ? v.filter((id) => typeof id === "string") : [];
    return { pinned: ids(value.pinned), recent: ids(value.recent).slice(0, 4) };
  } catch {
    return fallback;
  }
}

export function useCommandHistory(commands: Command[], selection: boolean) {
  const [prefs, setPrefs] = useState(load);
  // Another tab may have saved since this one opened, so change what is stored
  // now and leave the rest of it alone.
  function save(change: (stored: Preferences) => Partial<Preferences>) {
    const stored = load(prefs);
    const next = { ...stored, ...change(stored) };
    setPrefs(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* session only */
    }
  }
  function togglePin(id: string) {
    if (id.startsWith("open-file:")) return;
    const unpin = prefs.pinned.includes(id);
    save(({ pinned }) => {
      const others = pinned.filter((p) => p !== id);
      return { pinned: unpin ? others : [id, ...others] };
    });
  }
  const actions = commands.map((command) => ({
    ...command,
    run() {
      if (!isAvailable(command)) return;
      if (!command.id.startsWith("open-file:")) {
        save(({ recent }) => ({
          recent: [
            command.id,
            ...recent.filter((id) => id !== command.id),
          ].slice(0, 4),
        }));
      }
      command.run();
    },
  }));
  return {
    actions,
    order: (items: Command[]) => prioritize(items, prefs, selection),
    pinned: prefs.pinned,
    togglePin,
  };
}
