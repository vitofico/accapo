import { useState } from "react";
import { prioritize, type Preferences } from "./authoring.js";
import { isAvailable, type Command } from "./registry.js";

const key = "accapo.commandHistory.v1";

function load(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    const ids = (v: unknown) =>
      Array.isArray(v) ? v.filter((id) => typeof id === "string") : [];
    return { pinned: ids(value.pinned), recent: ids(value.recent).slice(0, 4) };
  } catch {
    return { pinned: [], recent: [] };
  }
}

export function useCommandHistory(commands: Command[], selection: boolean) {
  const [prefs, setPrefs] = useState(load);
  function save(next: Preferences) {
    setPrefs(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* session only */
    }
  }
  function togglePin(id: string) {
    if (id.startsWith("open-file:")) return;
    const pinned = prefs.pinned.includes(id)
      ? prefs.pinned.filter((p) => p !== id)
      : [id, ...prefs.pinned];
    save({ ...prefs, pinned });
  }
  const actions = commands.map((command) => ({
    ...command,
    run() {
      if (!isAvailable(command)) return;
      if (!command.id.startsWith("open-file:")) {
        save({
          ...prefs,
          recent: [
            command.id,
            ...prefs.recent.filter((id) => id !== command.id),
          ].slice(0, 4),
        });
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
