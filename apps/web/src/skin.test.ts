import { describe, it, expect } from "vitest";
import { applySkin, resolveInitialSkin, setSkin, SKIN_STORAGE_KEY } from "./skin.js";

function fakeRoot() {
  const attrs = new Map<string, string>();
  return {
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
    get: (k: string) => attrs.get(k) ?? null,
  };
}
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe("resolveInitialSkin", () => {
  it("defaults to Golden Ochre when nothing is stored", () => {
    expect(resolveInitialSkin({ stored: null })).toBe("golden-ochre");
  });
  it.each(["golden-ochre", "studio", "press", "aegean"])("honors saved %s", (stored) => {
    expect(resolveInitialSkin({ stored })).toBe(stored);
  });
  it("falls back to Golden Ochre on an invalid stored value", () => {
    expect(resolveInitialSkin({ stored: "neon" })).toBe("golden-ochre");
  });
});

describe("applySkin", () => {
  it("Golden Ochre removes a previous explicit palette attribute", () => {
    const root = fakeRoot();
    root.setAttribute("data-skin", "press");
    applySkin("golden-ochre", root as unknown as HTMLElement);
    expect(root.get("data-skin")).toBeNull();
  });
  it.each(["studio", "press", "aegean"] as const)("%s sets data-skin", (skin) => {
    const root = fakeRoot();
    applySkin(skin, root as unknown as HTMLElement);
    expect(root.get("data-skin")).toBe(skin);
  });
});

describe("setSkin", () => {
  it("applies and persists", () => {
    const root = fakeRoot();
    const storage = fakeStorage();
    setSkin("press", { root: root as unknown as HTMLElement, storage });
    expect(root.get("data-skin")).toBe("press");
    expect(storage.getItem(SKIN_STORAGE_KEY)).toBe("press");
  });
  it("never throws when storage rejects", () => {
    const root = fakeRoot();
    const storage = { getItem: () => null, setItem: () => { throw new Error("nope"); }, removeItem: () => {} };
    expect(() => setSkin("press", { root: root as unknown as HTMLElement, storage })).not.toThrow();
  });
});
