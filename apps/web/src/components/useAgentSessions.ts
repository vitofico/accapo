/**
 * useAgentSessions — thin React hook over the pure agent-sessions store.
 *
 * Loads sessions from localStorage on mount (and on projectId change), then
 * exposes mutators that read the chats other tabs saved, compute the next state
 * via the pure helpers, flush it to localStorage, and call setState, all in a
 * single synchronous step so React and localStorage always agree.
 */

import { useEffect, useRef, useState } from "react";
import { threadKey } from "./agent-thread.js";

import {
  type AgentSession,
  type SessionMessage,
  type SessionsState,
  appendMessage as pureAppendMessage,
  createSession,
  deleteSession,
  loadSessions,
  renameSession,
  restoreSession,
  saveSessionsWithinQuota,
  selectSession,
  sessionsKey,
  purgeConversationText,
  withStoredSessions,
} from "./agent-sessions.js";

// ---------------------------------------------------------------------------
// Return type
// ---------------------------------------------------------------------------

export interface UseAgentSessionsResult {
  sessions: AgentSession[];
  active: AgentSession;
  activeId: string;
  select(id: string): void;
  create(inUse: ReadonlySet<string>): void;
  rename(id: string, title: string): void;
  remove(id: string): void;
  restore(session: AgentSession, activate: boolean): void;
  appendMessage(sessionId: string, msg: SessionMessage): void;
  setPrivate(id: string, value: boolean): void;
  purgeText(inUse: ReadonlySet<string>): void;
  clearState: "idle" | "failed" | "cleared";
  /** False while the store does not hold the latest chats. */
  saved: boolean;
  /** Counts the saves that had to remove old chats to fit. */
  removedForSpace: number;
  retentionDays: number;
  setRetentionDays(days: number, inUse: ReadonlySet<string>): void;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useAgentSessions(
  projectId?: string,
  /** The chats that hold a draft, a run or unsent text in this tab. */
  chatsInUse: () => ReadonlySet<string> = () => new Set(),
): UseAgentSessionsResult {
  const [clearState, setClearState] = useState<UseAgentSessionsResult["clearState"]>("idle");
  const [saved, setSaved] = useState(true);
  const [removedForSpace, setRemovedForSpace] = useState(0);
  const retentionKey = `galley.agentRetentionDays.${projectId ?? "default"}`;
  const [retentionDays, setDays] = useState(() => {
    try { return Math.max(0, Number(globalThis.localStorage?.getItem(retentionKey)) || 0); } catch { return 0; }
  });
  const [state, setState] = useState<SessionsState>(() =>
    purgeConversationText(loadSessions(undefined, projectId), retentionDays > 0 ? Date.now() - retentionDays * 86400000 : -Infinity),
  );

  // The latest state of this tab, and whether the store holds it too.
  const latest = useRef(state);
  const stored = useRef(true);
  const inUse = useRef(chatsInUse);
  inUse.current = chatsInUse;

  /** This tab's chats with the changes other tabs saved. After a failed save the
   * store is older than this tab, which then goes by its own copy. */
  function current(): SessionsState {
    return stored.current
      ? withStoredSessions(undefined, projectId, latest.current, inUse.current())
      : latest.current;
  }

  function commit(next: SessionsState): boolean {
    const result = saveSessionsWithinQuota(undefined, projectId, next, inUse.current());
    if (result.state !== next) setRemovedForSpace((n) => n + 1);
    stored.current = result.saved;
    latest.current = result.state;
    setSaved(result.saved);
    setState(result.state);
    return result.saved;
  }

  const loadedProject = useRef(projectId);
  // Reload when the project/room changes — mirrors AgentPanel's thread reload effect.
  useEffect(() => {
    if (loadedProject.current === projectId) {
      // The panel this one replaces records its ended run while unmounting, which
      // is after this one first read the chats.
      const { activeId } = latest.current;
      const again = loadSessions(undefined, projectId);
      commit(again.sessions.some((s) => s.id === activeId)
        ? purgeConversationText({ ...again, activeId }, retentionDays > 0 ? Date.now() - retentionDays * 86400000 : -Infinity)
        : latest.current);
      return;
    }
    loadedProject.current=projectId;
    setClearState("idle");
    let days = 0;
    try { days = Math.max(0, Number(globalThis.localStorage?.getItem(retentionKey)) || 0); } catch { /* optional preference */ }
    setDays(days);
    commit(purgeConversationText(loadSessions(undefined, projectId), days > 0 ? Date.now() - days * 86400000 : -Infinity));
  }, [projectId]);

  // Another tab of this project saved its chats.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== sessionsKey(projectId)) return;
      latest.current = current();
      setState(latest.current);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [projectId]);

  // ---------------------------------------------------------------------------
  // Exposed mutators — each applies one pure change to the current chats and
  // saves the result, so React and localStorage never diverge.
  // ---------------------------------------------------------------------------

  function select(id: string): void {
    commit(selectSession(current(), id));
  }

  function create(inUse: ReadonlySet<string>): void {
    commit(createSession(current(), Date.now(), inUse));
  }

  function rename(id: string, title: string): void {
    commit(renameSession(current(), id, title));
  }

  function remove(id: string): void {
    commit(deleteSession(current(), id, Date.now()));
  }

  function restore(session: AgentSession, activate: boolean): void {
    commit(restoreSession(current(), session, activate));
  }

  function appendMessage(sessionId: string, msg: SessionMessage): void {
    setClearState(status => status === "cleared" ? "idle" : status);
    commit(pureAppendMessage(current(), sessionId, msg));
  }

  function setPrivate(id: string, value: boolean) {
    const previous = current();
    commit({ ...previous, sessions: previous.sessions.map(session => session.id === id ? { ...session, ephemeral: value } : session) });
  }
  function purgeText(inUse: ReadonlySet<string>) {
    const next = purgeConversationText(current(), undefined, inUse);
    let legacyCleared = false;
    try {
      globalThis.localStorage.removeItem(threadKey(projectId));
      legacyCleared = true;
    } catch { /* Report the failed store even if the other one succeeds. */ }
    const cleared = commit(next);
    setClearState(cleared && legacyCleared ? "cleared" : "failed");
  }
  function setRetentionDays(days: number, inUse: ReadonlySet<string>) {
    setDays(days);
    try { globalThis.localStorage?.setItem(retentionKey, String(days)); } catch { /* optional preference */ }
    if (days > 0) commit(purgeConversationText(current(), Date.now() - days * 86400000, inUse));
  }

  // ---------------------------------------------------------------------------
  // Derived values
  // ---------------------------------------------------------------------------

  const { sessions, activeId } = state;
  const active = sessions.find((s) => s.id === activeId) ?? sessions[0];

  // sessions is always ≥1 (loadSessions guarantees it), so sessions[0] is safe.
  // The cast tells TypeScript we're certain.
  return {
    sessions,
    active: active as AgentSession,
    activeId,
    select,
    create,
    rename,
    remove,
    restore,
    appendMessage,
    setPrivate,
    purgeText,
    clearState,
    saved,
    removedForSpace,
    retentionDays,
    setRetentionDays,
  };
}
