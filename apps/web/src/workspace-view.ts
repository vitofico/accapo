/** Writing presentation only; editor and preview retain their mounted state. */
export type WorkspaceView = "write" | "split" | "preview";
export const WORKSPACE_VIEW_KEY = "galley.workspace.view";

export function loadWorkspaceView(): WorkspaceView {
  try {
    const value = localStorage.getItem(WORKSPACE_VIEW_KEY);
    if (value === "write" || value === "preview") return value;
  } catch {
    /* storage unavailable */
  }
  return "split";
}

export function saveWorkspaceView(view: WorkspaceView): void {
  try {
    localStorage.setItem(WORKSPACE_VIEW_KEY, view);
  } catch {
    /* storage unavailable */
  }
}
