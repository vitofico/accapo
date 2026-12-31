/**
 * `usePanes` — the editor-shell layout model (roadmap #11.1).
 *
 * The shell is a CSS grid whose track list is driven by custom properties
 * (`--col-*`). This hook owns the per-column `fr` weights and the collapsed
 * flags, persists them to `localStorage` under a versioned key, and exposes
 * pointer-drag / collapse / reset handlers.
 *
 * The math + persistence are factored into the pure functions below so they can
 * be unit-tested without a browser; the React hook is a thin wrapper.
 */
import { useCallback, useMemo, useRef, useState } from "react";

/** Bumped if the persisted shape ever changes incompatibly. */
export const PANES_VERSION = 1;
export const PANES_KEY = `galley.panes.v${PANES_VERSION}`;

/** The grid columns, in DOM order. */
const COLS = ["editor", "center", "sidebar"] as const;
/** "files" is no grid column: the file list is docked beside the grid (#19.2), and
 * only its open/closed choice is kept here. */
export type ColName = (typeof COLS)[number] | "files";

/**
 * Default `fr` weights. The preview (`center`) is weighted wider than the editor: a
 * page is only legible with enough width, and an editor-heavy split shrank an A5
 * page (and its text) into a cramped pane.
 */
export const DEFAULTS: Record<string, number> = { editor: 0.88, center: 1.24, sidebar: 0.92 };

/** Which columns can be collapsed (a focused-writing view). */
const COLLAPSIBLE: readonly ColName[] = ["sidebar", "files"];

/** The layout's name in storage, where saved widths live under it. */
const STORED_AS = "rail";

/** Minimum `fr` weight a column may be dragged to (keeps a pane usable). */
export const MIN_FR = 0.18;

export type PanesState = {
  sizes: Record<string, number>;
  collapsed: Record<string, boolean>;
};

/** The pristine state: default weights, nothing collapsed. */
export function defaultState(): PanesState {
  return { sizes: { ...DEFAULTS }, collapsed: {} };
}

/**
 * Coerce arbitrary parsed JSON into a valid state, dropping unknown
 * keys and clamping sizes. Returns the default state for anything unusable so a
 * corrupt/old payload can never break the shell.
 */
export function sanitize(raw: unknown): PanesState {
  const base = defaultState();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<PanesState>;
  if (r.sizes && typeof r.sizes === "object") {
    for (const c of COLS) {
      const v = (r.sizes as Record<string, unknown>)[c];
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        base.sizes[c] = Math.max(MIN_FR, v);
      }
    }
  }
  if (r.collapsed && typeof r.collapsed === "object") {
    for (const c of COLLAPSIBLE) {
      if ((r.collapsed as Record<string, unknown>)[c] === true) base.collapsed[c] = true;
    }
  }
  return base;
}

/** Read + sanitize persisted state (try/catch like the `galley.provider` usage). */
export function loadState(initiallyCollapsed: readonly ColName[] = []): PanesState {
  const fallback = defaultState();
  for (const col of initiallyCollapsed) {
    if (COLLAPSIBLE.includes(col)) fallback.collapsed[col] = true;
  }
  try {
    const raw = localStorage.getItem(PANES_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || !parsed[STORED_AS]) return fallback;
    return sanitize(parsed[STORED_AS]);
  } catch {
    return fallback;
  }
}

export function saveState(state: PanesState): void {
  try {
    localStorage.setItem(PANES_KEY, JSON.stringify({ [STORED_AS]: state }));
  } catch {
    /* ignore quota/availability errors */
  }
}

/**
 * Apply a drag between two columns, `left` and `right` of the splitter. `deltaFr`
 * is the signed change in `fr` weight to move from the right column into the
 * left one. Both stay >= MIN_FR (the drag is clamped at the joint). Pure.
 */
export function resizeAt(
  sizes: Record<string, number>,
  left: ColName,
  right: ColName,
  deltaFr: number,
): Record<string, number> {
  const leftSize = sizes[left] ?? 0;
  const rightSize = sizes[right] ?? 0;
  const total = leftSize + rightSize;
  let nextLeft = leftSize + deltaFr;
  nextLeft = Math.max(MIN_FR, Math.min(total - MIN_FR, nextLeft));
  const nextRight = total - nextLeft;
  return { ...sizes, [left]: nextLeft, [right]: nextRight };
}

/** Convert a pixel delta over a container width into an `fr` delta. */
export function pxToFr(
  sizes: Record<string, number>,
  visible: readonly ColName[],
  deltaPx: number,
  containerPx: number,
): number {
  if (containerPx <= 0) return 0;
  // Only visible columns occupy track space, so their fr total maps onto the
  // full container width.
  const visibleTotal = visible.reduce((s, c) => s + (sizes[c] ?? 0), 0);
  if (visibleTotal <= 0) return 0;
  return (deltaPx / containerPx) * visibleTotal;
}

/**
 * The grid `grid-template-columns` track list as CSS custom properties. A
 * collapsed column becomes `0fr` (the pane itself is hidden via `aria-hidden`/
 * display in the component), so its splitter and width vanish.
 */
export function gridVars(
  sizes: Record<string, number>,
  collapsed: Record<string, boolean>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of COLS) {
    out[`--col-${c}`] = collapsed[c] ? "0fr" : `${sizes[c] ?? 0}fr`;
  }
  return out;
}

/** Where a drag starts: its two columns, and every column that has a width. */
export type ResizeStart = {
  left: ColName;
  right: ColName;
  visible: readonly ColName[];
  clientX: number;
};

export type UsePanes = {
  state: PanesState;
  vars: Record<string, string>;
  isCollapsed: (col: ColName) => boolean;
  toggleCollapse: (col: ColName) => void;
  beginResize: (start: ResizeStart) => void;
  /** Continuous drag update (pointer move). */
  dragTo: (clientX: number, containerPx: number) => void;
  endResize: () => void;
  /** Reset the widths to defaults (double-click a splitter). Closed panes stay closed. */
  reset: () => void;
};

export function usePanes(initiallyCollapsed: readonly ColName[] = []): UsePanes {
  const [state, setState] = useState<PanesState>(() => loadState(initiallyCollapsed));
  const drag = useRef<(ResizeStart & { sizes: Record<string, number> }) | null>(null);

  const beginResize = useCallback(
    (start: ResizeStart) => {
      drag.current = { ...start, sizes: { ...state.sizes } };
    },
    [state.sizes],
  );

  const dragTo = useCallback(
    (clientX: number, containerPx: number) => {
      const d = drag.current;
      if (!d) return;
      const deltaFr = pxToFr(d.sizes, d.visible, clientX - d.clientX, containerPx);
      const sizes = resizeAt(d.sizes, d.left, d.right, deltaFr);
      // Live update without persisting on every pixel; persisted on endResize.
      setState((s) => ({ ...s, sizes }));
    },
    [],
  );

  const endResize = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    // Persist the settled sizes.
    setState((s) => {
      saveState(s);
      return s;
    });
  }, []);

  const toggleCollapse = useCallback(
    (col: ColName) => {
      setState((s) => {
        const next = { ...s, collapsed: { ...s.collapsed } };
        if (next.collapsed[col]) delete next.collapsed[col];
        else next.collapsed[col] = true;
        saveState(next);
        return next;
      });
    },
    [],
  );

  const reset = useCallback(() => {
    setState((s) => {
      const next = { ...s, sizes: { ...DEFAULTS } };
      saveState(next);
      return next;
    });
  }, []);

  const isCollapsed = useCallback((col: ColName) => state.collapsed[col] === true, [state.collapsed]);

  const vars = useMemo(
    () => gridVars(state.sizes, state.collapsed),
    [state.sizes, state.collapsed],
  );

  return { state, vars, isCollapsed, toggleCollapse, beginResize, dragTo, endResize, reset };
}
