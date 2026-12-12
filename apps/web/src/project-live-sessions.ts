/** Runtime-only handles let recovery include drafts retained across SPA routing. */
import type { CollabProject } from "@galley/collab";
import type { DraftStore } from "./collab-session.js";
export interface LiveProjectDraft {
  project: CollabProject;
  whenReady: Promise<void>;
  persistence?: DraftStore;
}
const sessions = new Map<string, Set<LiveProjectDraft>>();
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
export function registerLiveProjectSession(
  projectId: string,
  session: LiveProjectDraft,
): () => void {
  const bucket = sessions.get(projectId) ?? new Set();
  bucket.add(session);
  sessions.set(projectId, bucket);
  session.project.doc.on("update", notify);
  const off = session.persistence?.subscribe?.(notify);
  notify();
  return () => {
    off?.();
    session.project.doc.off("update", notify);
    bucket.delete(session);
    if (!bucket.size) sessions.delete(projectId);
    notify();
  };
}
export function outstandingDrafts() {
  return [...sessions.values()].flatMap(bucket => [...bucket]).filter(session => {
    const state = session.persistence?.getState?.();
    return !!state && state.revision > state.committedRevision;
  });
}
export function installDraftLifecycle(win: Window, doc: Document) {
  const warn = (event: BeforeUnloadEvent) => {
    if (outstandingDrafts().length) {
      event.preventDefault();
      event.returnValue = true;
    }
  };
  let armed = false;
  const update = () => {
    const pending = outstandingDrafts().length > 0;
    if (pending === armed) return;
    armed = pending;
    if (armed) win.addEventListener("beforeunload",warn);
    else win.removeEventListener("beforeunload",warn);
  };
  const flush = () => {
    for (const draft of outstandingDrafts()) void draft.persistence?.flush?.().catch(()=>{});
  };
  const visibility = () => {if (doc.visibilityState === "hidden") flush();};
  doc.addEventListener("visibilitychange",visibility);
  win.addEventListener("pagehide",flush);
  const off = subscribeLiveProjectDrafts(update);
  update();
  return () => {
    off();
    win.removeEventListener("beforeunload",warn);
    win.removeEventListener("pagehide",flush);
    doc.removeEventListener("visibilitychange",visibility);
  };
}
export function liveProjectSessions(projectId: string): LiveProjectDraft[] {
  return [...(sessions.get(projectId) ?? [])];
}
export function subscribeLiveProjectDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
