/**
 * Roadmap #4 — the CRDT snapshot / compaction / restore core (ADR-0018 §2).
 *
 * A `CrdtStore` persists a project's Yjs state as an append-only **update log**
 * plus periodic **snapshots** (so the log doesn't grow unbounded); loading a doc
 * replays a snapshot + the tail. These are the pure, offline Yjs primitives
 * behind that — no store, no IO, framework-free. Because the CRDT is the source
 * of truth (ADR-0018 §1), `restoreDoc` is also how an import/restore rehydrates
 * state losslessly into a live doc.
 */
import * as Y from "yjs";

/** Encode a doc's entire current state as a single update ("snapshot"). */
export function snapshotDoc(doc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(doc);
}

/**
 * Apply one update or a sequence of updates (a snapshot, or snapshot + tail) into
 * a doc — a fresh empty `Y.Doc` by default — and return it. Yjs updates are
 * commutative/idempotent, so order doesn't affect the converged state.
 */
export function restoreDoc(updates: Uint8Array | Uint8Array[], into: Y.Doc = new Y.Doc()): Y.Doc {
  const list = Array.isArray(updates) ? updates : [updates];
  for (const u of list) Y.applyUpdate(into, u);
  return into;
}

/**
 * Compact an update log into a single snapshot. Implemented by replaying into a
 * throwaway doc and re-encoding its state — unambiguously correct and order-
 * independent (vs `Y.mergeUpdates`, a lower-level optimization we don't need yet).
 * The compacted snapshot keeps only reachable state (incl. tombstones), so it's
 * typically far smaller than the raw op-by-op log. An empty log yields a valid
 * empty-state update (restores to an empty doc, never throws).
 */
export function compactUpdates(updates: Uint8Array[]): Uint8Array {
  const doc = new Y.Doc();
  try {
    for (const u of updates) Y.applyUpdate(doc, u);
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Appended updates after which the sync server folds an open room's log into one
 * snapshot, where no storage quota bounds that log (docs/perf-notes.md).
 */
export const COMPACTION_MAX_LOG_ENTRIES = 512;
