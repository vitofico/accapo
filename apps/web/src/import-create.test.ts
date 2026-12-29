import { afterEach, describe, expect, it, vi } from "vitest";
import { CollabProject } from "@galley/collab";
import * as Y from "yjs";
import { createProjectWithBinaries, persistReviewedProject } from "./import-create.js";
import { InMemoryBlobBackend, PersistentBlobStore } from "./idb-blob-store.js";
import type { CreateProjectSeed } from "./project-create.js";

const seed: CreateProjectSeed = {
  kind: "import",
  files: [{ path: "/main.typ", text: "Imported" }],
  mainPath: "/main.typ",
  demoHistory: false,
};
const image = {
  path: "/figure.png",
  bytes: new Uint8Array([0x89, 80, 78, 71]),
};

describe("reviewed project handoff", () => {
  it.each([[], [image]].map((assets) => ({ assets })))(
    "can reopen before the editor mounts ($assets.length assets)",
    async ({ assets }) => {
      const blobs = new PersistentBlobStore(new InMemoryBlobBackend());
      const reopened = new CollabProject();
      const grant = vi.spyOn(blobs, "markServable");
      const writes: Uint8Array[] = [];
      await persistReviewedProject("a", seed, assets, blobs, (name, doc) => {
        expect(name).toBe("galley-local-project-v1-a");
        doc.on("update", (update) => writes.push(update));
        return {
          whenSynced: Promise.resolve(),
          flush: async () => {
            expect(grant).not.toHaveBeenCalled();
            expect(writes).toHaveLength(1);
            Y.applyUpdate(reopened.doc, writes[0]!);
          },
          destroy() {},
        };
      });
      expect(reopened.toProjectInput()).toMatchObject({
        main: seed.mainPath,
        files: seed.files,
      });
      const pointers = reopened.snapshot().binaryFiles ?? [];
      expect(pointers).toHaveLength(assets.length);
      for (const p of pointers) {
        expect(await blobs.isServable(p.hash)).toBe(true);
        expect(await blobs.get(p.hash)).toEqual(image.bytes);
      }
      reopened.doc.destroy();
    },
  );

  it("fails closed on a rejected write and never grants staged assets", async () => {
    const blobs = new PersistentBlobStore(new InMemoryBlobBackend());
    const destroy = vi.fn();
    const grant = vi.spyOn(blobs, "markServable");
    await expect(
      persistReviewedProject("b", seed, [image], blobs, () => ({
        whenSynced: Promise.resolve(),
        destroy,
        flush: async () => {
          throw new Error("quota");
        },
      })),
    ).rejects.toThrow("quota");
    expect(destroy).toHaveBeenCalledOnce();
    expect(grant).not.toHaveBeenCalled();
  });

  it("does not commit an incomplete project when an asset fails to save", async () => {
    const flush = vi.fn();
    const blobs = new PersistentBlobStore(new InMemoryBlobBackend(1));
    await expect(
      persistReviewedProject("b", seed, [image], blobs, () => ({
        whenSynced: Promise.resolve(),
        destroy() {},
        flush,
      })),
    ).rejects.toThrow();
    expect(flush).not.toHaveBeenCalled();
  });
});

describe("a project that could not be created", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("leaves no database behind and reports the original error", async () => {
    const request = (settle: string, error?: Error) => {
      const result: Record<string, unknown> = { error };
      queueMicrotask(() => (result[settle] as () => void)());
      return result;
    };
    const deleted: string[] = [];
    vi.stubGlobal("indexedDB", {
      open: () => request("onerror", new Error("quota")),
      deleteDatabase: (name: string) => {
        deleted.push(name);
        return request("onsuccess");
      },
    });
    let id = "";
    await expect(
      createProjectWithBinaries(seed, [image], (minted) => { id = minted; }),
    ).rejects.toThrow("quota");
    expect(deleted.sort()).toEqual([`galley-local-project-v1-${id}`, `galley.blobs.${id}`]);
  });
});
