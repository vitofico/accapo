import type { ProjectSnapshot } from "@galley/collab";
import {
  libraryCacheKey,
  libraryOwnerScope,
  READING_PREFIX,
} from "./library-activity.js";

export interface Stop {
  name: string;
  fileId: string;
  position: number[];
}
export interface Reading {
  last?: Stop | null;
  trail?: Stop[];
  remember?: boolean;
  tasks?: { open: number; revision: string; at: number } | null;
  verified?: { digest: string; revision: string; at: number };
  requested?: { revision: string; at: number };
  dismissed?: number;
}
function key(id: string) {
  const scope = libraryOwnerScope();
  if (!scope) throw new Error("No local profile");
  return READING_PREFIX + libraryCacheKey(id, scope);
}
export function reading(id: string): Reading {
  try {
    const data = JSON.parse(localStorage.getItem(key(id)) ?? "{}");
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}
export function remember(id: string, patch: Partial<Reading>) {
  try {
    localStorage.setItem(key(id), JSON.stringify({ ...reading(id), ...patch }));
    return true;
  } catch {
    return false;
  }
}
// A CRDT epoch only has meaning during this mount. Compare the portable
// contents on demand across sessions, excluding tombstones and transient IDs.
export async function portableDigest(snapshot: ProjectSnapshot) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      snapshot.files
        .filter((f) => !f.deleted)
        .map((f) => [f.path, f.text, f.fileId === snapshot.mainFileId]),
      snapshot.binaryFiles
        ?.filter((f) => !f.deleted)
        .map((f) => [f.path, f.hash, f.size]) ?? [],
    ]),
  );
  const result = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(result), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
export async function recordVerifiedCopy(
  id: string,
  snapshot: ProjectSnapshot,
  revision: string,
) {
  const digest = await portableDigest(snapshot);
  if (
    !remember(id, {
      verified: { digest, revision, at: Date.now() },
      dismissed: 0,
    })
  )
    throw Error("Verification record unavailable");
  window.dispatchEvent(new Event("accapo-copy-verified"));
}
export function requestReviews(id: string) {
  try {
    sessionStorage.setItem("accapo.openReviews", key(id));
  } catch {}
}
export function consumeReviews(id: string) {
  try {
    if (sessionStorage.getItem("accapo.openReviews") !== key(id)) return false;
    sessionStorage.removeItem("accapo.openReviews");
    return true;
  } catch {
    return false;
  }
}
