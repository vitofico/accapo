/**
 * `SplitPanes` — a hand-rolled, dependency-free resizable/collapsible grid shell
 * (roadmap #11.1). Panes are laid out in a CSS grid whose flexible tracks are
 * driven by `--col-*` custom properties from `usePanes`; thin fixed-width
 * splitter tracks sit between neighbouring visible panes.
 *
 * Dragging a splitter resizes the two panes it joins (live). Double-clicking a
 * splitter, or Enter on a focused one, resets the widths to defaults. Collapse toggles live inside the
 * relevant panes (the consumer renders them); a collapsed column is driven to
 * `0fr` and its splitter hidden.
 *
 * No external resize library: pointer events + a window-level move/up listener.
 */
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { type ColName, type UsePanes, MIN_FR } from "../usePanes.js";
import { ui } from "../ui-locale.js";
import { splitKeyStepPx, splitterAria } from "./split-keyboard.js";

const SPLITTER_PX = 6;

/** What a reader calls each pane, which differs from the internal column name. */
const PANE_NAMES: Record<ColName, string> = {
  files: "files",
  editor: "editor",
  center: "page",
  sidebar: "agent",
};

/**
 * The visible pane that shares a splitter with the visible pane at `index`: the
 * nearest one before it, across any collapsed pane in between.
 */
function leftOfSplitter(
  cols: ColName[],
  isCollapsed: (c: ColName) => boolean,
  index: number,
): ColName | undefined {
  if (isCollapsed(cols[index]!)) return undefined;
  return cols.slice(0, index).reverse().find((c) => !isCollapsed(c));
}

/**
 * The grid `grid-template-columns` track list for the rendered panes: one track
 * per pane, with a splitter track ONLY where a splitter is actually rendered,
 * just before the right one of the two visible panes it joins. A collapsed pane
 * contributes no splitter track — emitting a 0px ghost track would desync tracks
 * from DOM children and shove a visible pane into the dead slot (the
 * files-collapse → editor-vanishes bug).
 */
export function buildTrackList(
  cols: ColName[],
  isCollapsed: (c: ColName) => boolean,
  splitterPx: number = SPLITTER_PX,
): string[] {
  const tracks: string[] = [];
  cols.forEach((col, i) => {
    if (leftOfSplitter(cols, isCollapsed, i)) tracks.push(`${splitterPx}px`);
    tracks.push(`var(--col-${col})`);
  });
  return tracks;
}

export type Pane = {
  col: ColName;
  /** The pane's rendered content. */
  node: ReactNode;
};

/** A single draggable splitter between two visible panes. */
function Splitter({
  left,
  right,
  leftFr,
  rightFr,
  onBegin,
  onNudge,
  onReset,
}: {
  left: ColName;
  right: ColName;
  /** `fr` weights of the two panes this splitter joins (for the ARIA range). */
  leftFr: number;
  rightFr: number;
  onBegin: (left: ColName, right: ColName, clientX: number) => void;
  /** L9: keyboard nudge — a signed pixel delta through the same resize pipeline. */
  onNudge: (left: ColName, right: ColName, deltaPx: number) => void;
  onReset: () => void;
}) {
  // L9: a focusable separator that announces its position + responds to arrows
  // (ARIA "window splitter" pattern). A vertical separator resizes horizontally,
  // so Left/Right move it; the value is the LEFT pane's share of this joint.
  const aria = splitterAria(leftFr, rightFr, MIN_FR);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ui("Resize {left} and {right}")
        .replace("{left}", ui(PANE_NAMES[left]))
        .replace("{right}", ui(PANE_NAMES[right]))}
      aria-valuenow={aria.now}
      aria-valuemin={aria.min}
      aria-valuemax={aria.max}
      tabIndex={0}
      className="pane-splitter"
      data-testid="splitter"
      data-left={left}
      data-right={right}
      onPointerDown={(e) => {
        // Only the primary button drags; capture so we keep events if the pointer
        // leaves the thin handle.
        if (e.button !== 0) return;
        (e.target as Element).setPointerCapture?.(e.pointerId);
        onBegin(left, right, e.clientX);
        e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onReset();
          return;
        }
        const deltaPx = splitKeyStepPx(e.key);
        if (deltaPx === 0) return;
        e.preventDefault();
        onNudge(left, right, deltaPx);
      }}
      onDoubleClick={onReset}
    >
      <span className="pane-splitter-grip" aria-hidden="true" />
    </div>
  );
}

export function SplitPanes({
  panes,
  controller,
  className,
}: {
  panes: Pane[];
  controller: UsePanes;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const { vars, isCollapsed, beginResize, dragTo, endResize, reset } = controller;

  const containerWidth = () => ref.current?.clientWidth ?? 0;

  const cols = panes.map((p) => p.col);
  const visible = cols.filter((c) => !isCollapsed(c));

  const onBegin = (left: ColName, right: ColName, clientX: number) => {
    dragging.current = true;
    document.body.classList.add("panes-dragging");
    beginResize({ left, right, visible, clientX });
  };

  // L9: a keyboard nudge is a discrete, immediately-settled drag through the SAME
  // pipeline (so it shares `resizeAt`'s MIN_FR clamp + persistence). The drag delta
  // is `clientX - startX`, so a start of 0 + a move of `deltaPx` applies exactly
  // `deltaPx` — no need for the splitter's real screen position.
  const onNudge = (left: ColName, right: ColName, deltaPx: number) => {
    beginResize({ left, right, visible, clientX: 0 });
    dragTo(deltaPx, containerWidth());
    endResize();
  };

  // Window-level move/up so a fast drag that outruns the 6px handle still tracks.
  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!dragging.current) return;
      dragTo(e.clientX, containerWidth());
    };
    const up = () => {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.classList.remove("panes-dragging");
      endResize();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragTo, endResize]);

  // Build the grid track list. A collapsed pane's column is 0fr (from `vars`); the
  // splitter that would join it is dropped from BOTH the DOM and the track list so
  // tracks and children stay aligned (see buildTrackList).
  const tracks = buildTrackList(cols, isCollapsed);

  const style = {
    ...vars,
    gridTemplateColumns: tracks.join(" "),
  } as React.CSSProperties;

  return (
    <div ref={ref} className={className} style={style}>
      {panes.map((p, i) => {
        const left = leftOfSplitter(cols, isCollapsed, i);
        return (
          <Fragmented key={p.col}>
            {left && (
              <Splitter
                left={left}
                right={p.col}
                leftFr={controller.state.sizes[left] ?? 0}
                rightFr={controller.state.sizes[p.col] ?? 0}
                onBegin={onBegin}
                onNudge={onNudge}
                onReset={reset}
              />
            )}
            {p.node}
          </Fragmented>
        );
      })}
    </div>
  );
}

/** Splitters must be direct grid children, so we can't wrap pairs in a div. */
function Fragmented({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
