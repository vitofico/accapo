import { describe, it, expect } from "vitest";
import { CollabProject, sha256Hex, writeUstar } from "@galley/collab";
import { captureCompleteVersion } from "./complete-version.js";
import {
  BACKUP_MANIFEST_PATH,
  buildRecoveryBackup,
  readPortableHistory,
  verifyBackupFiles,
  verifyRecoveryBackup,
} from "./project-backup.js";
import {
  readNativeProjectTar,
  readProjectArchive,
} from "./components/native-project-import.js";
const author = { kind: "human", userId: "test" } as const;
function project() {
  const value = new CollabProject();
  const main = value.create("/main.typ", "Hello", author);
  value.setMain(main, author);
  return value;
}

describe("verified portable recovery backups", () => {
  it("preflights missing figures and will not verify an explicitly partial backup", async () => {
    const live = project();
    const hash = await sha256Hex(new Uint8Array([1]));
    live.createBinary(
      "/missing.png",
      { type: "binary", hash, size: 1, mime: "image/png" },
      author,
    );
    const result = await buildRecoveryBackup(
      live.snapshot(),
      async () => undefined,
    );
    expect(result.missing).toEqual(["/missing.png"]);
    await expect(
      verifyRecoveryBackup(result.bytes, async () => ({
        ok: true,
        diagnostics: [],
        pageCount: 1,
        durationMs: 0,
      })),
    ).rejects.toThrow("partial backup");
    live.destroy();
  });

  it("transfers three named milestones in order with labels, authors, timestamp and deduplicated historical bytes", async () => {
    const live = project();
    const bytes = new Uint8Array([1, 2]);
    const hash = await sha256Hex(bytes);
    const binary = live.createBinary(
      "/old.png",
      { type: "binary", hash, size: 2, mime: "image/png" },
      author,
    );
    const tree = await captureCompleteVersion(
      live.snapshot(),
      async () => bytes,
      { name: "Writer", email: "writer@example.com" },
    );
    live.deleteBinary(binary, author);
    const versions = [1, 2, 3].map((number) => ({
      name: `Milestone ${number}`,
      message: `Message ${number}`,
      contributors: ["Writer"],
      createdAt: number,
      tree,
    }));
    const backup = await buildRecoveryBackup(
      live.snapshot(),
      async () => bytes,
      versions,
    );
    const unpacked = readNativeProjectTar(backup.bytes);
    expect(
      unpacked.files.filter((file) => file.path.startsWith(".galley/blobs/")),
    ).toHaveLength(1);
    const history = await readPortableHistory(unpacked.files);
    expect(history?.versions).toEqual(versions);
    expect(history?.blobs).toEqual([{ hash, bytes }]);
    const imported = await readProjectArchive(backup.bytes, "backup.tar");
    expect(
      imported.portableHistory?.versions.map((version) => version.name),
    ).toEqual(["Milestone 1", "Milestone 2", "Milestone 3"]);
    expect(imported.files.map((file) => file.path)).toEqual(["/main.typ"]);
    live.destroy();
  });

  it("reconstructs and compiles only scratch input and detects tampered file bytes", async () => {
    const live = project();
    const original = live.toProjectInput();
    const backup = await buildRecoveryBackup(
      live.snapshot(),
      async () => undefined,
    );
    const result = await verifyRecoveryBackup(backup.bytes, async (input) => {
      expect(input).toMatchObject({
        kind: "project",
        main: "/main.typ",
        files: [{ path: "/main.typ", text: "Hello" }],
      });
      return { ok: true, diagnostics: [], pageCount: 1, durationMs: 0 };
    });
    expect(result.check.ok).toBe(true);
    expect(live.toProjectInput()).toEqual(original);
    const unpacked = readNativeProjectTar(backup.bytes);
    const entries = unpacked.files.map((file) => ({
      type: "file" as const,
      path: file.path,
      bytes:
        file.path === "main.typ"
          ? new TextEncoder().encode("tampered")
          : file.bytes!,
    }));
    await expect(
      verifyRecoveryBackup(writeUstar(entries), async () => ({
        ok: true,
        diagnostics: [],
        pageCount: 1,
        durationMs: 0,
      })),
    ).rejects.toThrow("integrity mismatch: main.typ");
    const without = unpacked.files.filter((file) => file.path !== "main.typ");
    await expect(verifyBackupFiles(without)).rejects.toThrow(
      "missing or unexpected",
    );
    expect(
      unpacked.files.some((file) => file.path === BACKUP_MANIFEST_PATH),
    ).toBe(true);
    live.destroy();
  });
});

it("verifies and reconstructs native instruction text exactly along with the manuscript", async () => {
  const live = project();
  const instructions = "Keep this exact steering.\nLiteral $& and café.\n";
  live.create("/.galley/instructions", instructions, author);
  const backup = await buildRecoveryBackup(
    live.snapshot(),
    async () => undefined,
  );
  await verifyRecoveryBackup(backup.bytes, async (input) => {
    if (typeof input === "string")
      throw new Error("Expected a reconstructed project");
    expect(
      input.files.find((file) => file.path === "/.galley/instructions")?.text,
    ).toBe(instructions);
    return { ok: true, diagnostics: [], pageCount: 1, durationMs: 0 };
  });
  live.destroy();
});

it("refuses an unimportable history archive and directs the writer to a live-only recovery copy", async () => {
  const live = project();
  const bytes = new Uint8Array([7]);
  const hash = await sha256Hex(bytes);
  const pointer = live.createBinary(
    "/historical.png",
    { type: "binary", hash, size: 1, mime: "image/png" },
    author,
  );
  const tree = await captureCompleteVersion(live.snapshot(), async () => bytes);
  live.deleteBinary(pointer, author);
  await expect(
    buildRecoveryBackup(live.snapshot(), async () => undefined, [
      { name: "Milestone", tree },
    ]),
  ).rejects.toThrow("Use Source bundle for a live-only recovery copy");
  expect(
    (await buildRecoveryBackup(live.snapshot(), async () => undefined)).missing,
  ).toEqual([]);
  live.destroy();
});
