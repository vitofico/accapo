/**
 * The agent pane's OLD single-thread history (roadmap #15). Conversations live
 * in agent-sessions.ts now; this module only reads a stored thread so it can be
 * migrated. Every localStorage access fails safe to an EMPTY thread.
 */

/** How a run ended, for the history entry's status badge. */
export type ThreadStatus = "finished" | "stopped" | "error";

/** One past run in the pane's history. Small + bounded by construction. */
export interface ThreadEntry {
  /** Stable per-entry id (React key + clear-one target if ever needed). */
  id: string;
  /** The user's request prompt that started the run (trimmed + capped). */
  request: string;
  /** How the run ended. */
  status: ThreadStatus;
  /** The run's `AgentRunOutcome` when it finished (omitted for stop/error). */
  outcome?: string;
  /** A short human summary of the outcome (trimmed + capped). */
  summary: string;
  /** Unix-ms timestamp the entry was recorded. */
  at: number;
}

/** localStorage key PREFIX; the project/room id is appended for isolation. */
export const THREAD_KEY_PREFIX = "galley.agentThread.";

/** The id used when no project/room id is supplied (single-shell fallback). */
export const DEFAULT_THREAD_ID = "default";

/** Cap on retained entries — the oldest are dropped past this. */
export const MAX_ENTRIES = 50;

/** Cap on each stored string field (request/summary) — bounds the store. */
export const MAX_SUMMARY_LEN = 280;

/** The minimal storage surface this module needs (a subset of `Storage`). */
export interface ThreadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * The localStorage key for a project/room's thread. Namespaced under the
 * `galley.*` convention; the id keeps two projects' histories isolated. Falls
 * back to a single default id when none is given (e.g. the single-file shell,
 * which has no room id to thread through props).
 */
export function threadKey(id?: string | null): string {
  const safe = id && id.trim() ? id.trim() : DEFAULT_THREAD_ID;
  return `${THREAD_KEY_PREFIX}${safe}`;
}

function cap(s: string, max = MAX_SUMMARY_LEN): string {
  const t = s.trim();
  return t.length > max ? t.slice(0, max) : t;
}

/** Structural validation of a parsed value as a `ThreadEntry`. */
function isEntry(v: unknown): v is ThreadEntry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === "string" &&
    typeof e.request === "string" &&
    (e.status === "finished" || e.status === "stopped" || e.status === "error") &&
    typeof e.summary === "string" &&
    typeof e.at === "number" &&
    (e.outcome === undefined || typeof e.outcome === "string")
  );
}

/**
 * Normalize any parsed value into a bounded, valid thread: keep only well-formed
 * entries, re-cap their string fields (defends against a hand-edited store), and
 * enforce the retention cap. A non-array → empty.
 */
function normalize(parsed: unknown): ThreadEntry[] {
  if (!Array.isArray(parsed)) return [];
  const valid = parsed.filter(isEntry).map((e) => ({
    id: e.id,
    request: cap(e.request),
    status: e.status,
    ...(e.outcome ? { outcome: cap(e.outcome) } : {}),
    summary: cap(e.summary),
    at: e.at,
  }));
  return valid.length > MAX_ENTRIES ? valid.slice(valid.length - MAX_ENTRIES) : valid;
}

function resolveStorage(storage: ThreadStorage | null | undefined): ThreadStorage | null {
  if (storage === undefined) {
    return (globalThis as { localStorage?: ThreadStorage }).localStorage ?? null;
  }
  return storage;
}

/**
 * Load a project/room's thread. Fails SAFE to an empty thread on every error
 * path: storage unavailable, read throws (private mode / blocked), corrupt or
 * non-array JSON, or wrong-shape entries. Never throws.
 */
export function loadThread(storage: ThreadStorage | null | undefined, id?: string | null): ThreadEntry[] {
  const s = resolveStorage(storage);
  if (!s) return [];
  try {
    const raw = s.getItem(threadKey(id));
    if (!raw) return [];
    return normalize(JSON.parse(raw));
  } catch {
    return [];
  }
}
