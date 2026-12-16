import { describe, it, expect } from "vitest";
import type { ProviderConfig } from "@galley/shared";
import {
  PROVIDER_KEY,
  saveStoredImageModel,
  loadStoredImageModel,
  loadStoredProvider,
  saveStoredProvider,
  clearStoredProvider,
  type ProviderStorage,
} from "./provider-storage.js";

it("keeps image preference independent of temporary text and preserves it when storage denies a change", () => {
  const store = fakeStorage();
  saveStoredProvider(CONFIG, store);
  expect(saveStoredImageModel("one", store).ok).toBe(true);
  saveStoredProvider({ ...CONFIG, model: "temporary" }, store, false);
  expect(saveStoredImageModel("two", store).ok).toBe(true);
  expect(loadStoredProvider(store)?.model).toBe("temporary");
  expect(JSON.parse(store.map.get(PROVIDER_KEY)!)).toEqual(CONFIG);
  const denied = () => { throw new Error("storage denied"); };
  const blocked = { ...store, setItem: denied, removeItem: denied };
  expect(saveStoredImageModel("three", blocked).ok).toBe(false);
  expect(saveStoredImageModel(null, blocked).ok).toBe(false);
  expect(loadStoredImageModel(store)).toBe("two");
  clearStoredProvider(store);
  expect(loadStoredImageModel(store)).toBe("two");
  expect(saveStoredImageModel(null, store).ok).toBe(true);
  expect(loadStoredImageModel(store)).toBeNull();
});

/** Map-backed fake of the storage slice (the Node gate has no localStorage). */
function fakeStorage(
  seed?: Record<string, string>,
): ProviderStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(seed ?? {}));
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const CONFIG: ProviderConfig = {
  kind: "openai-compatible",
  label: "My provider",
  baseUrl: "https://api.example.test/v1",
  model: "gpt-test",
  isLocal: false,
  transport: { mode: "direct", apiKey: "sk-local-only" },
};

describe("provider-storage", () => {
  it("pins the legacy shell's storage key, so both shells share one config", () => {
    // App.tsx has always persisted under this exact key; the seam MUST match it
    // or a provider configured in one shell would go dark in the other.
    expect(PROVIDER_KEY).toBe("galley.provider");
  });

  it("round-trips a config through save → load", () => {
    const store = fakeStorage();
    saveStoredProvider(CONFIG, store);
    expect(store.map.has(PROVIDER_KEY)).toBe(true);
    expect(loadStoredProvider(store)).toEqual(CONFIG);
  });

  it("reads a config persisted by the LEGACY shell (raw JSON under the same key)", () => {
    // Byte-shape compatibility: App.tsx does a plain JSON.stringify of the config.
    const store = fakeStorage({ [PROVIDER_KEY]: JSON.stringify(CONFIG) });
    expect(loadStoredProvider(store)).toEqual(CONFIG);
  });

  it("returns null when nothing is stored", () => {
    expect(loadStoredProvider(fakeStorage())).toBeNull();
  });

  it("fails soft (null) on malformed or shape-less stored values", () => {
    expect(
      loadStoredProvider(fakeStorage({ [PROVIDER_KEY]: "{not json" })),
    ).toBeNull();
    expect(
      loadStoredProvider(fakeStorage({ [PROVIDER_KEY]: '"just a string"' })),
    ).toBeNull();
    expect(
      loadStoredProvider(fakeStorage({ [PROVIDER_KEY]: "42" })),
    ).toBeNull();
    expect(
      loadStoredProvider(
        fakeStorage({ [PROVIDER_KEY]: '{"label":"no kind"}' }),
      ),
    ).toBeNull();
  });

  it("clearStoredProvider removes the stored config (Use Demo)", () => {
    const store = fakeStorage();
    saveStoredProvider(CONFIG, store);
    clearStoredProvider(store);
    expect(loadStoredProvider(store)).toBeNull();
    expect(store.map.has(PROVIDER_KEY)).toBe(false);
  });

  it("swallows storage write failures (quota / private mode)", () => {
    const store: ProviderStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("quota");
      },
    };
    expect(() => saveStoredProvider(CONFIG, store)).not.toThrow();
    expect(() => clearStoredProvider(store)).not.toThrow();
  });
});

it("keeps a temporary provider only until reload and leaves the remembered choice intact", async () => {
  const store = fakeStorage();
  expect(saveStoredProvider(CONFIG, store)).toEqual({
    ok: true,
    scope: "device",
  });
  const temporary = { ...CONFIG, model: "temporary" };
  expect(saveStoredProvider(temporary, store, false)).toEqual({
    ok: true,
    scope: "memory",
  });
  expect(loadStoredProvider(store)).toEqual(temporary);
  expect(JSON.parse(store.map.get(PROVIDER_KEY)!)).toEqual(CONFIG);
  expect(clearStoredProvider(store).ok).toBe(true);
  expect(loadStoredProvider(store)).toBeNull();
});

it("reports silent storage failures, including failed removal", () => {
  const store = fakeStorage({ [PROVIDER_KEY]: JSON.stringify(CONFIG) });
  store.setItem = () => {};
  store.removeItem = () => {};
  expect(saveStoredProvider({ ...CONFIG, model: "another" }, store)).toEqual({
    ok: false,
    reason: "unconfirmed",
  });
  expect(clearStoredProvider(store)).toEqual({
    ok: false,
    reason: "unconfirmed",
  });
  expect(loadStoredProvider(store)).toEqual(CONFIG);
});
