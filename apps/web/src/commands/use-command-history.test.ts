import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useCommandHistory } from "./use-command-history.js";
import type { Command } from "./registry.js";

const command = (id: string): Command => ({
  id,
  title: id,
  group: "Test",
  run: () => {},
});

/** The palette state of one tab, read from storage as the tab opens. */
function openTab() {
  let history!: ReturnType<typeof useCommandHistory>;
  renderToStaticMarkup(
    createElement(() => {
      history = useCommandHistory([command("a"), command("b")], false);
      return null;
    }),
  );
  return history;
}

afterEach(() => vi.unstubAllGlobals());

it("keeps the pins and recent commands of two open tabs", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  const first = openTab();
  const second = openTab();
  first.togglePin("a");
  first.actions[0]!.run();
  second.togglePin("b");
  second.actions[1]!.run();
  expect(JSON.parse([...stored.values()][0]!)).toEqual({
    pinned: ["b", "a"],
    recent: ["b", "a"],
  });

  openTab().togglePin("a");
  expect(openTab().pinned).toEqual(["b"]);
});
