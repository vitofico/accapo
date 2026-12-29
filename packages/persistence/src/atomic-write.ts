/** The one way small files reach the data volume: complete, durable and private. */
import { randomBytes } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

/** A unique sibling to write to, or to move a file to, before it is final. */
export const tempSibling = (path: string): string =>
  `${path}.tmp-${randomBytes(8).toString("hex")}`;

/** Sync a folder, so that a name just added to it survives a power cut. */
async function syncDir(path: string): Promise<void> {
  const dir = await open(path, "r");
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

/** Replace `path` in one step. A failed write leaves the old file and no leftovers. */
export async function writeAtomic(
  path: string,
  data: string | Uint8Array,
): Promise<void> {
  const tmp = tempSibling(path);
  try {
    const file = await open(tmp, "wx", 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, path);
    await syncDir(dirname(path));
  } finally {
    await rm(tmp, { force: true });
  }
}
