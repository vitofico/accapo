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
  notify();
  return () => {
    session.project.doc.off("update", notify);
    bucket.delete(session);
    if (!bucket.size) sessions.delete(projectId);
    notify();
  };
}
export function liveProjectSessions(projectId: string): LiveProjectDraft[] {
  return [...(sessions.get(projectId) ?? [])];
}
export function subscribeLiveProjectDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
