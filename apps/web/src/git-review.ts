import type { VersionedFile } from "@galley/shared";
import type { FetchGitResult, Materialize } from "./git-sync-ops.js";
import type { GitSyncPushOutcome } from "./git-sync-types.js";
import {
  compareVersionTrees,
  type VersionComparison,
} from "./version-compare.js";

export type PushReview =
  | { ok: false; error: string }
  | {
      ok: true;
      comparison: VersionComparison;
      publish: (signal?: AbortSignal) => Promise<GitSyncPushOutcome>;
    };

/** The manifest and private project settings are part of the approval too. */
export function unchanged(base: VersionedFile[], current: VersionedFile[]) {
  const { added, removed, modified } = compareVersionTrees(base, current, {
    includeManifest: true,
  }).summary;
  return added + removed + modified === 0;
}

export async function reviewPush(
  read: Materialize,
  fetchRemote: (onTip: (tip: string) => void) => Promise<FetchGitResult>,
  publish: (
    files: VersionedFile[],
    tip: string | null,
    signal?: AbortSignal,
  ) => Promise<GitSyncPushOutcome>,
): Promise<PushReview> {
  const local = read();
  if (!local.ok) return { ok: false, error: local.reason };
  let tip: string | null = null;
  const remote = await fetchRemote((oid) => {
    tip = oid;
  });
  if (!remote.ok)
    return {
      ok: false,
      error: remote.error ?? "Could not read the remote branch.",
    };
  if (remote.candidate && !tip)
    return { ok: false, error: "Unable to verify the remote commit." };
  const comparison = compareVersionTrees(remote.candidate ?? [], local.files, {
    includeManifest: true,
  });
  let used = false;
  return {
    ok: true,
    comparison,
    publish: async (signal) => {
      if (used) return { ok: false, error: "Review the branch again." };
      used = true;
      const current = read();
      if (!current.ok) return { ok: false, error: current.reason };
      if (!unchanged(local.files, current.files))
        return {
          ok: false,
          error: "The project changed. Review the push again.",
        };
      return signal ? publish(local.files, tip, signal) : publish(local.files, tip);
    },
  };
}

export function reviewImport(
  read: Materialize,
  candidate: VersionedFile[],
  apply: () => void,
) {
  function prepare(
    current: ReturnType<Materialize>,
    refreshed = false,
  ): ImportReview {
    if (!current.ok) return { ok: false, error: current.reason };
    return {
      ok: true,
      refreshed,
      comparison: compareVersionTrees(current.files, candidate, {
        includeManifest: true,
      }),
      accept: () => {
        const latest = read();
        if (!latest.ok || !unchanged(current.files, latest.files))
          return prepare(latest, true);
        apply();
        return null;
      },
    };
  }
  return prepare(read());
}

export type ImportReview =
  | { ok: false; error: string }
  | {
      ok: true;
      refreshed: boolean;
      comparison: VersionComparison;
      accept: () => ImportReview | null;
    };
