import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWorkspaceView, saveWorkspaceView } from "./workspace-view.js";

afterEach(() => vi.unstubAllGlobals());

describe("workspace writing view", () => {
  it("defaults to Split when storage is missing, corrupt, or unavailable", () => {
    for (const value of [null, "bad-view", "split"]) {
      vi.stubGlobal("localStorage", { getItem: () => value });
      expect(loadWorkspaceView()).toBe("split");
    }
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("unavailable");
      },
    });
    expect(loadWorkspaceView()).toBe("split");
  });

  it("restores Write and Preview and tolerates a failed preference write", () => {
    for (const view of ["write", "preview"] as const) {
      const store = new Map<string, string>();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      });
      saveWorkspaceView(view);
      expect(loadWorkspaceView()).toBe(view);
    }
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("full");
      },
    });
    expect(() => saveWorkspaceView("split")).not.toThrow();
  });
});
