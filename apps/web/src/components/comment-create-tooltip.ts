/**
 * The floating "Comment" affordance over a live text selection (Comments Phase A,
 * Layer 3). A CodeMirror `showTooltip` extension: whenever the editor holds a
 * non-empty selection it floats a toolbar at the selection head, and
 * clicking it hands the snapshotted range up to the host (`onComment`) to open
 * the create composer.
 *
 * Why a CM tooltip and NOT a React overlay positioned from `view.coordsAtPos`:
 * the `.editor` host is `overflow: hidden` (`styles.css`), so an absolutely
 * positioned React bubble would be clipped at the pane edge and wouldn't track
 * the editor's own scroll. The `showTooltip` facet anchors INSIDE CodeMirror's
 * tooltip layer, which already handles scroll-follow + viewport flipping — the
 * same machinery the autocomplete + diagnostics tooltips ride on.
 *
 * The tooltip is recomputed from a `StateField` watching `state.selection`, so it
 * appears/moves/clears as the selection changes with zero React involvement. The
 * button click reads the LIVE selection off the view (never a stale closure) and
 * fires `onComment`; the host snapshots it (like `openReviseSelection`) before
 * opening the composer.
 */
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import { encodeAnchor } from "@galley/collab";
import type * as Y from "yjs";
import { selectionFromEditor } from "../revise-selection.js";

/**
 * A snapshotted selection the host turns into a new thread. The relative-position
 * anchors are encoded HERE, at selection time (off the live `ytext`), not at submit
 * time — so a concurrent remote edit during the compose window can't mis-anchor the
 * thread. `from`/`to`/`text` are carried for the composer's quoted-text display.
 */
export interface CommentSelection {
  from: number;
  to: number;
  text: string;
  /** Encoded Yjs relative position of the range start, pinned at selection time. */
  anchorStart: Uint8Array;
  /** Encoded Yjs relative position of the range end, pinned at selection time. */
  anchorEnd: Uint8Array;
}

/** Open the create composer for a snapshotted selection (host-provided). */
export type CommentSelectionHandler = (selection: CommentSelection) => void;

/** Editor focus gained/lost — drives the tooltip field to recompute on blur. */
const focusEffect = StateEffect.define<boolean>();

/**
 * Build the selection-anchored "Comment" tooltip extension. `onComment` is read
 * through a stable wrapper at mount so the host can pass a fresh closure without
 * remounting the editor (the button calls the latest handler). The bubble only
 * shows while the editor holds focus (cleared on blur) and the anchors are encoded
 * at selection time off the live `ytext`.
 */
export function commentCreateTooltip({
  ytext,
  onComment,
  onAction,
}: {
  onAction?: (id: string) => void;
  /** The shared `Y.Text` the selection lives in — anchors are encoded off it. */
  ytext: Y.Text;
  onComment: CommentSelectionHandler;
}): Extension {
  // The bubble is gated on editor focus: without it, the field only recomputed on
  // selection/doc change, so the bubble would linger after focus left the editor.
  // We track focus in the field (seeded false; flipped by `focusEffect`) and clear
  // the bubble whenever the editor isn't focused.
  const tooltipField = StateField.define<{
    focused: boolean;
    tooltip: Tooltip | null;
  }>({
    create: () => ({ focused: false, tooltip: null }),
    update(value, tr) {
      let focused = value.focused;
      for (const e of tr.effects) if (e.is(focusEffect)) focused = e.value;
      // Recompute only when something that affects the bubble changed.
      if (focused === value.focused && !tr.selection && !tr.docChanged)
        return value;
      return {
        focused,
        tooltip: focused
          ? buildTooltip(tr.state.selection.main, ytext, onComment, onAction)
          : null,
      };
    },
    provide: (f) => showTooltip.from(f, (v) => v.tooltip),
  });
  const focusWatcher = EditorView.updateListener.of((u) => {
    if (u.focusChanged)
      u.view.dispatch({ effects: focusEffect.of(u.view.hasFocus) });
  });
  return [tooltipField, focusWatcher, bubbleTheme];
}

/**
 * Bubble chrome via `baseTheme` (never `styles.css`) — a small accent pill that
 * rides CodeMirror's tooltip layer. Accent tokens from `theme.css`, never the
 * destructive `--err`.
 */
const bubbleTheme = EditorView.baseTheme({
  // Neutralize the default tooltip chrome around OUR bubble (it provides its own).
  ".cm-tooltip:has(.cm-comment-bubble)": {
    border: "none",
    background: "transparent",
    boxShadow: "none",
  },
  ".cm-comment-bubble": {
    display: "inline-flex",
    width: "max-content",
    gap: "3px",
    padding: "3px",
    flexWrap: "wrap",
    maxWidth: "min(90vw, 30rem)",
    background: "var(--paper-raised)",
    border: "1px solid var(--line)",
    borderRadius: "10px",
    boxShadow: "var(--shadow-2)",
  },
  ".cm-comment-bubble-btn": {
    font: "inherit",
    fontSize: "0.78rem",
    fontWeight: "600",
    lineHeight: "1",
    padding: "0.55rem 0.48rem",
    border: "1px solid transparent",
    borderRadius: "7px",
    background: "var(--paper-raised)",
    color: "var(--ink)",
    cursor: "pointer",
  },
  "@media (max-width: 430px)": {
    ".cm-comment-bubble": {
      display: "grid",
      gridTemplateColumns: "repeat(3, 1fr)",
      gap: "2px",
    },
    ".cm-comment-bubble-btn": { minHeight: "2.5rem" },
  },
  ".cm-comment-bubble-btn:hover": {
    background: "var(--accent-soft)",
  },
});

/**
 * PURE: the tooltip anchor offset for a selection range, or null when the range
 * is empty/collapsed (no bubble). Anchors at the END of the selection — its head,
 * where the cursor rests. Exposed for unit testing the appear/clear decision
 * without a CodeMirror view.
 */
export function selectionTooltipPos(range: {
  from: number;
  to: number;
}): number | null {
  return range.to <= range.from ? null : range.to;
}

/** A non-empty selection floats the bubble at its head; an empty one clears it. */
function buildTooltip(
  range: { from: number; to: number },
  ytext: Y.Text,
  onComment: CommentSelectionHandler,
  onAction?: (id: string) => void,
): Tooltip | null {
  const pos = selectionTooltipPos(range);
  if (pos === null) return null;
  // Float ABOVE the head so the bubble never covers the text being commented on.
  return {
    pos,
    above: true,
    strictSide: false,
    arrow: false,
    create: (view) => renderBubble(view, ytext, onComment, onAction),
  };
}

/** The bubble DOM: contextual actions on the live selection. */
function renderBubble(
  view: EditorView,
  ytext: Y.Text,
  onComment: CommentSelectionHandler,
  onAction?: (id: string) => void,
) {
  const dom = document.createElement("div");
  dom.className = "cm-comment-bubble";
  dom.setAttribute("role", "group");
  dom.setAttribute("aria-label", "Selected passage");
  const add = (label: string, run: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-comment-bubble-btn";
    button.textContent = label;
    // Keep the editor selection alive through the click, including touch taps.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (selectionFromEditor(view.state)) run();
    });
    dom.appendChild(button);
    return button;
  };
  if (onAction && !view.state.readOnly) {
    add("Review", () => onAction("review-selection"));
    add("Revise", () => onAction("revise-selection"));
    add("Illustrate", () => onAction("generate-image"));
    add("Cite", () => onAction("add-citation"));
  }
  add("Comment", () => {
    const sel = selectionFromEditor(view.state);
    if (!sel) return;
    onComment({
      ...sel,
      anchorStart: encodeAnchor(ytext, sel.from),
      anchorEnd: encodeAnchor(ytext, sel.to),
    });
  }).setAttribute("data-testid", "comment-add");
  if (onAction)
    add("•••", () => onAction("more")).setAttribute(
      "aria-label",
      "More commands",
    );
  return { dom };
}
