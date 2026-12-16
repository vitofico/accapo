/** Contents shares a single active panel with the workspace tools. */
export const DOCK_IDS = ["files", "search", "history", "git", "insert", "outline", "tools"] as const;
export type DockId = (typeof DOCK_IDS)[number];

/** Tabs of the single docked Insert panel. */
export const INSERT_TABS = ["catalog", "figure", "plot", "image", "citation", "table", "import"] as const;
export type InsertTab = (typeof INSERT_TABS)[number];

export interface DockState {
  /** The currently docked panel, or `null` when the dock is empty. */
  open: DockId | null;
  /** The Insert panel's active tab (remembered while the dock is closed). */
  insertTab: InsertTab;
}

/** Card titles for the DockedPanel header, keyed by panel. */
export const DOCK_TITLES: Record<DockId, string> = {
  files: "Files",
  search: "Search",
  history: "Version history",
  git: "Git sync",
  insert: "Insert",
  outline: "Outline",
  tools: "Document tools",
};

/** Restore Files for a pinned desktop drawer. Other tools are transient. */
export function initialDockState(filesClosed: boolean): DockState {
  return { open: filesClosed ? null : "files", insertTab: "figure" };
}

/** Open a specific panel (palette commands, programmatic opens). Idempotent. */
export function openDock(state: DockState, id: DockId): DockState {
  return { ...state, open: id };
}

/** Close the dock entirely (card ✕, Escape inside a panel, post-Accept). */
export function closeDock(state: DockState): DockState {
  return { ...state, open: null };
}

/**
 * Close the dock ONLY if `id` is the docked panel — the host's per-panel
 * `onClose` callbacks use this so a stale close (from a panel that was just
 * replaced by another) can never dismiss the newcomer.
 */
export function closeDockIf(state: DockState, id: DockId, returnTo: DockId | null = null): DockState {
  return state.open === id ? { ...state, open: returnTo } : state;
}

/** Open the Insert panel at a specific tab (or just switch tabs when docked). */
export function openInsertTab(state: DockState, tab: InsertTab): DockState {
  return { ...state, open: "insert", insertTab: tab };
}
