import { sha256Hex, type ProjectSnapshot } from "@galley/collab";
import { readProjectArchive } from "./components/native-project-import.js";
import { buildRecoveryBackup } from "./project-backup.js";

/** Only release a complete, importable copy of the pre-organization source. */
export async function organizationBackup(
  snapshot: ProjectSnapshot,
  getBytes: (hash: string) => Promise<Uint8Array | undefined>,
  signal: AbortSignal,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const { bytes, missing } = await buildRecoveryBackup(snapshot, (hash) => {
    signal.throwIfAborted();
    return getBytes(hash);
  });
  signal.throwIfAborted();
  if (missing.length)
    throw new Error(
      `Recovery copy needs missing or damaged assets: ${missing.join(", ")}`,
    );

  // Archive checksums alone can't detect text lost during encoding or live
  // paths omitted by export. Compare the normal import against the original.
  const restored = await readProjectArchive(bytes, "before-organization.tar");
  signal.throwIfAborted();
  const files = snapshot.files.filter((file) => !file.deleted);
  const main = files.find((file) => file.fileId === snapshot.mainFileId);
  const texts = new Map(restored.files.map((file) => [file.path, file.text]));
  if (
    !main ||
    restored.mainPath !== main.path ||
    files.length !== texts.size ||
    files.some((file) => texts.get(file.path) !== file.text)
  )
    throw new Error(
      "The recovery copy could not preserve every source file and project setting exactly.",
    );

  const assets = (snapshot.binaryFiles ?? []).filter((file) => !file.deleted);
  const bodies = new Map(
    restored.binaryFiles.map((file) => [file.path, file.bytes]),
  );
  if (assets.length !== bodies.size)
    throw new Error("The recovery copy has a different set of assets.");
  for (const asset of assets) {
    const body = bodies.get(asset.path);
    if (
      !body ||
      body.length !== asset.size ||
      (await sha256Hex(body)) !== asset.hash
    )
      throw new Error(`The recovery copy could not preserve ${asset.path}.`);
    signal.throwIfAborted();
  }
  return bytes;
}
