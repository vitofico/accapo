import {
  CollabProject,
  registerAuthor,
  sha256Hex,
  type ProjectSnapshot,
} from "@galley/collab";
import { readProjectArchive } from "./components/native-project-import.js";
import { buildRecoveryBackup, type PortableVersion } from "./project-backup.js";
import {
  captureCollaboration,
  restoreCollaboration,
} from "./portable-collaboration.js";

/** Only release a complete, importable copy of the pre-organization source. */
export async function organizationBackup(
  snapshot: ProjectSnapshot,
  getBytes: (hash: string) => Promise<Uint8Array | undefined>,
  signal: AbortSignal,
  include?: { project: CollabProject; versions: PortableVersion[] },
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const collaboration =
    include && captureCollaboration(include.project, snapshot);
  const { bytes, missing } = await buildRecoveryBackup(
    snapshot,
    (hash) => {
      signal.throwIfAborted();
      return getBytes(hash);
    },
    include?.versions,
    collaboration,
  );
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
  if (include) {
    const history = restored.portableHistory;
    if (
      !history?.collaboration ||
      JSON.stringify(history.versions) !== JSON.stringify(include.versions)
    )
      throw new Error(
        "The recovery copy could not preserve the named versions.",
      );
    const scratch = new CollabProject();
    try {
      const writer = {
        kind: "human",
        userId: scratch.doc.clientID.toString(),
      } as const;
      scratch.seedIfPristine(restored.files, main.path, writer);
      registerAuthor(scratch, writer);
      await restoreCollaboration(scratch, history.collaboration, signal);
      if (
        JSON.stringify(captureCollaboration(scratch, scratch.snapshot())) !==
        JSON.stringify(collaboration)
      )
        throw new Error(
          "The recovery copy could not preserve comments and authorship.",
        );
    } finally {
      scratch.destroy();
    }
    signal.throwIfAborted();
  }
  return bytes;
}
