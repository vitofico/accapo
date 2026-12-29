/**
 * useAgentSessions — thin React hook over the pure agent-sessions store.
 *
 * Loads sessions from localStorage on mount (and on projectId change), then
 * exposes mutators that compute next state via the pure helpers, flush to
 * localStorage, and call setState — all in a single synchronous step so React
 * and localStorage always agree.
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
  saveSessions,
  selectSession,
  setSessionModel,
  purgeConversationText,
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
  setModel(id: string, modelId: string): void;
  setPrivate(id: string, value: boolean): void;
  purgeText(inUse: ReadonlySet<string>): void;
  clearState: "idle" | "failed" | "cleared";
  retentionDays: number;
  setRetentionDays(days: number, inUse: ReadonlySet<string>): void;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useAgentSessions(projectId?: string): UseAgentSessionsResult {
  const [clearState, setClearState] = useState<UseAgentSessionsResult["clearState"]>("idle");
  const retentionKey = `galley.agentRetentionDays.${projectId ?? "default"}`;
  const [retentionDays, setDays] = useState(() => {
    try { return Math.max(0, Number(globalThis.localStorage?.getItem(retentionKey)) || 0); } catch { return 0; }
  });
  const [state, setState] = useState<SessionsState>(() =>
    purgeConversationText(loadSessions(undefined, projectId), retentionDays > 0 ? Date.now() - retentionDays * 86400000 : -Infinity),
  );

  const loadedProject = useRef(projectId);
  // Reload when the project/room changes — mirrors AgentPanel's thread reload effect.
  useEffect(() => {
    if (loadedProject.current === projectId) {
      saveSessions(undefined,projectId,state);
      return;
    }
    loadedProject.current=projectId;
    setClearState("idle");
    let days = 0;
    try { days = Math.max(0, Number(globalThis.localStorage?.getItem(retentionKey)) || 0); } catch { /* optional preference */ }
    setDays(days);
    const next = purgeConversationText(loadSessions(undefined, projectId), days > 0 ? Date.now() - days * 86400000 : -Infinity);
    saveSessions(undefined, projectId, next);
    setState(next);
  }, [projectId]);

  // ---------------------------------------------------------------------------
  // Exposed mutators — each computes next state via a pure helper inside the
  // functional updater, persists THAT next state, and returns it, so React and
  // localStorage never diverge.
  // ---------------------------------------------------------------------------

  function select(id: string): void {
    setState((prev) => {
      const next = selectSession(prev, id);
      saveSessions(undefined, projectId, next);
      return next;
    });
  }

  function create(inUse: ReadonlySet<string>): void {
    setState((prev) => {
      const next = createSession(prev, Date.now(), inUse);
      saveSessions(undefined, projectId, next);
      return next;
    });
  }

  function rename(id: string, title: string): void {
    setState((prev) => {
      const next = renameSession(prev, id, title);
      saveSessions(undefined, projectId, next);
      return next;
    });
  }

  function remove(id: string): void {
    setState((prev) => {
      const next = deleteSession(prev, id, Date.now());
      saveSessions(undefined, projectId, next);
      return next;
    });
  }

  function restore(session: AgentSession, activate: boolean): void {
    setState((prev) => {
      const next = restoreSession(prev, session, activate);
      saveSessions(undefined, projectId, next);
      return next;
    });
  }

  function appendMessage(sessionId: string, msg: SessionMessage): void {
    setClearState(status => status === "cleared" ? "idle" : status);
    setState((prev) => {
      const next = pureAppendMessage(prev, sessionId, msg);
      saveSessions(undefined, projectId, next);
      return next;
    });
  }

  function setModel(id: string, modelId: string): void {
    setState((prev) => {
      const next = setSessionModel(prev, id, modelId);
      saveSessions(undefined, projectId, next);
      return next;
    });
  }

  function setPrivate(id: string, value: boolean) {
    setState(previous => {
      const next = { ...previous, sessions: previous.sessions.map(session => session.id === id ? { ...session, ephemeral: value } : session) };
      saveSessions(undefined, projectId, next);
      return next;
    });
  }
  function purgeText(inUse: ReadonlySet<string>) {
    const next = purgeConversationText(state, undefined, inUse);
    let legacyCleared = false;
    try {
      globalThis.localStorage.removeItem(threadKey(projectId));
      legacyCleared = true;
    } catch { /* Report the failed store even if the other one succeeds. */ }
    const cleared = saveSessions(undefined, projectId, next);
    setState(next);
    setClearState(cleared && legacyCleared ? "cleared" : "failed");
  }
  function setRetentionDays(days: number, inUse: ReadonlySet<string>) {
    setDays(days);
    try { globalThis.localStorage?.setItem(retentionKey, String(days)); } catch { /* optional preference */ }
    if (days > 0) setState(previous => {
      const next = purgeConversationText(previous, Date.now() - days * 86400000, inUse);
      saveSessions(undefined, projectId, next);
      return next;
    });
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
    setModel,
    setPrivate,
    purgeText,
    clearState,
    retentionDays,
    setRetentionDays,
  };
}
