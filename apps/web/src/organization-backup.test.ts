import { sha256Hex, type ProjectSnapshot } from "@galley/collab";
import { describe, expect, it, vi } from "vitest";
import {
  readNativeProjectTar,
  readProjectArchive,
} from "./components/native-project-import.js";
import { organizationBackup } from "./organization-backup.js";
import { BACKUP_MANIFEST_PATH } from "./project-backup.js";

const body = new Uint8Array([0, 255, 18]);
async function project(): Promise<ProjectSnapshot> {
  const pointer = {
    hash: await sha256Hex(body),
    size: body.length,
    mime: "image/png",
    deleted: false,
  };
  return {
    mainFileId: "main",
    duplicatePaths: [],
    files: [
      {
        fileId: "main",
        path: "/paper/start.typ",
        text: "\uFEFF= Café\r\nHello 🐝\n",
        deleted: false,
      },
      { fileId: "notes", path: "/notes", text: "", deleted: false },
      {
        fileId: "instructions",
        path: "/.galley/instructions",
        text: "Keep me.\n",
        deleted: false,
      },
      {
        fileId: "settings",
        path: "/.galley/workbench.json",
        text: '{"version":1,"bindings":[],"evidence":[],"reviews":[]}\n',
        deleted: false,
      },
      { fileId: "old", path: "/draft.typ", text: "Old", deleted: true },
    ],
    binaryFiles: [
      { ...pointer, fileId: "a", path: "/a.png" },
      { ...pointer, fileId: "b", path: "/fig/b.png" },
      { ...pointer, fileId: "old-binary", path: "/old.png", deleted: true },
    ],
  };
}

describe("pre-organization recovery copy", () => {
  it("reimports the original main, text, settings and all live asset paths without changing the source", async () => {
    const snapshot = await project();
    const before = structuredClone(snapshot);
    const bytes = await organizationBackup(
      snapshot,
      async () => body,
      new AbortController().signal,
    );
    const restored = await readProjectArchive(bytes, "recovery.tar");
    expect(restored.mainPath).toBe("/paper/start.typ");
    expect(restored.files).toEqual(
      before.files
        .filter((file) => !file.deleted)
        .map(({ path, text }) => ({ path, text }))
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
    );
    expect(restored.binaryFiles).toEqual([
      { path: "/a.png", bytes: body },
      { path: "/fig/b.png", bytes: body },
    ]);
    expect(
      readNativeProjectTar(bytes).files.some(
        (file) => file.path === BACKUP_MANIFEST_PATH,
      ),
    ).toBe(true);
    expect(snapshot).toEqual(before);
  });

  it.each([undefined, new Uint8Array([1, 2, 3])])(
    "refuses a partial archive for missing or damaged bytes (%s)",
    async (asset) => {
      await expect(
        organizationBackup(
          await project(),
          async () => asset,
          new AbortController().signal,
        ),
      ).rejects.toThrow("/a.png");
    },
  );

  it("rejects text that would change on a UTF-8 round trip even if the archive checksums match", async () => {
    const snapshot = await project();
    snapshot.files[1]!.text = "unpaired surrogate \uD800";
    await expect(
      organizationBackup(
        snapshot,
        async () => body,
        new AbortController().signal,
      ),
    ).rejects.toThrow("preserve every source");
  });

  it("refuses to silently omit unsupported live settings", async () => {
    const snapshot = await project();
    snapshot.files[1]!.path = "/.galley/private.json";
    await expect(
      organizationBackup(
        snapshot,
        async () => body,
        new AbortController().signal,
      ),
    ).rejects.toThrow("preserve every source");
  });

  it("honors cancellation before and during asset reads", async () => {
    const controller = new AbortController();
    const snapshot = await project();
    const getBytes = vi.fn(async () => {
      controller.abort();
      return body;
    });
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(
        organizationBackup(snapshot, getBytes, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
    expect(getBytes).toHaveBeenCalledTimes(1);
  });
});
