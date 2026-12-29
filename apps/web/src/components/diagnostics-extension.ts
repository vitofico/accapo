/**
 * In-editor diagnostics (roadmap #11.4, mechanism only).
 *
 * Paints compiler diagnostics into a CodeMirror 6 editor:
 *   - squiggly underline marks over each diagnostic's span (error vs warning),
 *   - a gutter marker on each diagnostic's start line (error vs warning),
 *   - the messages in a tooltip over the marked text and on the gutter marker.
 *
 * The marks live in one `StateField` per source, replaced with `setDiagnostics`.
 * All CSS ships via `EditorView.baseTheme(…)` so this never touches `styles.css`.
 *
 * DEFAULT-OFF: the field starts empty, so an editor that never dispatches an
 * effect renders byte-for-byte identically to one without this extension — no
 * marks, no gutter, no behaviour change. Callers that don't pass a `diagnostics`
 * prop hit exactly this path.
 *
 * Span coordinates: `Diagnostic.span` uses 1-based line/column (UTF-16 columns),
 * per `@galley/shared`'s `SourcePosition`. `diagnosticsToRanges` derives absolute
 * UTF-16 offsets from the document text + line/column (it does NOT trust the
 * span's cached `offset`/`endOffset`, which may be stale against the live doc).
 */
import {
  Decoration,
  type DecorationSet,
  EditorView,
  gutter,
  GutterMarker,
  hoverTooltip,
} from "@codemirror/view";
import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
} from "@codemirror/state";
import type { Diagnostic } from "@galley/shared";
import { ui } from "../ui-locale.js";

/** A resolved, paintable diagnostic range in absolute UTF-16 offsets. */
export interface DiagnosticRange {
  from: number;
  to: number;
  severity: string;
}

/**
 * PURE: map diagnostics' 1-based line/column spans into absolute UTF-16 offsets
 * into `docText`. Diagnostics without a span are skipped. Out-of-range lines and
 * columns are clamped into the document; zero/negative-width ranges are dropped.
 * Output order mirrors input order.
 */
export function diagnosticsToRanges(
  docText: string,
  diagnostics: Diagnostic[],
): DiagnosticRange[] {
  // Precompute the absolute start offset of each 1-based line.
  const lineStarts = lineStartOffsets(docText);
  const docLen = docText.length;
  const out: DiagnosticRange[] = [];

  for (const d of diagnostics) {
    if (!d.span) continue; // no span -> nothing to paint (safe skip)
    const from = posToOffset(d.span.start.line, d.span.start.column, lineStarts, docLen);
    const to = posToOffset(d.span.end.line, d.span.end.column, lineStarts, docLen);
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    if (hi <= lo) continue; // zero/negative width -> nothing to underline
    out.push({ from: lo, to: hi, severity: d.severity });
  }
  return out;
}

/** Absolute offset where each line begins (index 0 == line 1's start). */
function lineStartOffsets(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 /* \n */) starts.push(i + 1);
  }
  return starts;
}

/**
 * Convert a 1-based (line, column) into an absolute offset, clamped to the doc.
 * Column is 1-based, so column N sits at lineStart + (N - 1). The result is
 * clamped to [0, docLen] and never past the line's own end (the next line's
 * start, or docLen for the last line).
 */
function posToOffset(line: number, column: number, lineStarts: number[], docLen: number): number {
  const li = Math.max(0, Math.min(line - 1, lineStarts.length - 1));
  const lineStart = lineStarts[li] ?? 0;
  // End of this line's content = start of next line minus its newline, or docLen.
  const lineEnd = li + 1 < lineStarts.length ? (lineStarts[li + 1] ?? docLen) - 1 : docLen;
  const col0 = Math.max(0, column - 1);
  return Math.max(0, Math.min(lineStart + col0, lineEnd, docLen));
}

// ---------------------------------------------------------------------------
// CM6 extension
// ---------------------------------------------------------------------------

/**
 * Compile results describe the text that was compiled, so between compiles their
 * marks move with the edits. The live lint describes the current text and is
 * replaced after each edit. Each source keeps its own marks, so that a new lint
 * result never puts old compile positions back.
 */
export type DiagnosticSource = "compiler" | "lint";

const setDiagnosticsEffect = StateEffect.define<{
  source: DiagnosticSource;
  diagnostics: readonly Diagnostic[];
}>();

function underlineField(source: DiagnosticSource) {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      for (const e of tr.effects)
        if (e.is(setDiagnosticsEffect) && e.value.source === source)
          return buildUnderlines(tr.state, e.value.diagnostics);
      return tr.docChanged ? value.map(tr.changes) : value;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}
const underlineFields = [underlineField("compiler"), underlineField("lint")];

function buildUnderlines(state: EditorState, diagnostics: readonly Diagnostic[]): DecorationSet {
  // Most results are empty: skip copying the document.
  if (diagnostics.length === 0) return Decoration.none;
  const text = state.doc.toString();
  const marks = diagnostics.flatMap((diagnostic) =>
    diagnosticsToRanges(text, [diagnostic]).map(({ from, to, severity }) =>
      Decoration.mark({
        class: severity === "error" ? "cm-diagnostic-error" : "cm-diagnostic-warning",
        diagnostic,
      }).range(from, to),
    ),
  );
  return Decoration.set(marks, true);
}

/** The marked diagnostics that touch `from..to`, at their current positions. */
export function diagnosticsIn(
  state: EditorState,
  from: number,
  to: number,
): { from: number; to: number; diagnostic: Diagnostic }[] {
  const found: { from: number; to: number; diagnostic: Diagnostic }[] = [];
  for (const field of underlineFields)
    state.field(field).between(from, to, (start, end, mark) => {
      found.push({ from: start, to: end, diagnostic: mark.spec.diagnostic as Diagnostic });
    });
  return found;
}

class DiagnosticGutterMarker extends GutterMarker {
  constructor(
    private readonly severity: "error" | "warning",
    private readonly messages: string,
  ) {
    super();
  }
  override eq(other: DiagnosticGutterMarker): boolean {
    return other.severity === this.severity && other.messages === this.messages;
  }
  override toDOM(): Node {
    const span = document.createElement("span");
    span.className =
      this.severity === "error" ? "cm-diagnostic-gutter-error" : "cm-diagnostic-gutter-warning";
    span.textContent = this.severity === "error" ? "●" : "▲"; // ● / ▲
    // CodeMirror hides its gutters from screen readers, so a title is enough.
    span.title = this.messages;
    return span;
  }
}

/**
 * Gutter showing one marker per diagnostic line. Error wins over warning when
 * both land on the same line. Reads the underlines already built for this state,
 * so a visible line costs a range lookup instead of a scan of the document.
 */
const diagnosticGutter = gutter({
  class: "cm-diagnostic-gutter",
  lineMarker(view, line) {
    const found = diagnosticsIn(view.state, line.from, line.to).map(({ diagnostic }) => diagnostic);
    if (found.length === 0) return null;
    return new DiagnosticGutterMarker(
      found.some((d) => d.severity === "error") ? "error" : "warning",
      found.map((d) => [`${d.severity}: ${d.message}`, ...(d.hints ?? [])].join("\n")).join("\n\n"),
    );
  },
  // Only rebuild markers when diagnostics actually change.
  lineMarkerChange: (update) =>
    update.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect))) ||
    update.docChanged,
  // No `initialSpacer`: with no diagnostics the gutter reserves no width, so the
  // default-off path stays visually identical to an editor without this gutter.
});

/** Shows what is wrong with the marked text under the pointer. */
const diagnosticTooltip = hoverTooltip((view, pos, side) => {
  const found = diagnosticsIn(view.state, pos, pos).filter(
    ({ from, to }) => !(from === pos && side < 0) && !(to === pos && side > 0),
  );
  if (found.length === 0) return null;
  return {
    pos: Math.min(...found.map(({ from }) => from)),
    end: Math.max(...found.map(({ to }) => to)),
    above: true,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-diagnostic-tooltip";
      const line = (className: string, text: string) => {
        const row = dom.appendChild(document.createElement("div"));
        row.className = className;
        row.textContent = text;
      };
      for (const { diagnostic } of found) {
        line(`diag-${diagnostic.severity}`, `${diagnostic.severity}: ${diagnostic.message}`);
        for (const hint of diagnostic.hints ?? []) line("diag-hint", `${ui("Hint")} · ${hint}`);
      }
      return { dom };
    },
  };
});

const diagnosticsTheme = EditorView.baseTheme({
  ".cm-diagnostic-error": {
    // Design tokens (styles.css :root): proofreader's vermilion / olive warn.
    textDecoration: "underline wavy var(--err, #c0392b)",
    textDecorationSkipInk: "none",
  },
  ".cm-diagnostic-warning": {
    textDecoration: "underline wavy var(--warn, #8a5a0a)",
    textDecorationSkipInk: "none",
  },
  ".cm-diagnostic-gutter": {
    width: "1.1em",
    textAlign: "center",
  },
  ".cm-diagnostic-gutter-error": {
    color: "var(--err, #c0392b)",
    fontSize: "0.7em",
    lineHeight: "1",
  },
  ".cm-diagnostic-gutter-warning": {
    color: "var(--warn, #8a5a0a)",
    fontSize: "0.7em",
    lineHeight: "1",
  },
  ".cm-tooltip:has(.cm-diagnostic-tooltip)": {
    border: "1px solid var(--line-strong)",
    background: "var(--paper-raised)",
    color: "var(--ink)",
  },
  ".cm-diagnostic-tooltip": {
    maxWidth: "28rem",
    padding: "0.3rem 0.5rem",
    fontFamily: "var(--font-ui)",
    fontSize: "0.8rem",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  ".cm-diagnostic-tooltip .diag-hint": { color: "var(--ink-soft)" },
});

/**
 * The diagnostics extension. Holds an (initially empty) diagnostics set and
 * paints underlines + a gutter from it. Inert until `setDiagnostics` is
 * dispatched, so editors that never call it are unchanged.
 */
export function diagnosticsExtension(): Extension {
  return [underlineFields, diagnosticGutter, diagnosticTooltip, diagnosticsTheme];
}

/**
 * Replace the marks of one source in a live view (no remount). Pass `[]` to clear.
 * Safe to call from a React effect keyed on the prop.
 */
export function setDiagnostics(
  view: Pick<EditorView, "dispatch">,
  source: DiagnosticSource,
  diagnostics: readonly Diagnostic[],
): void {
  view.dispatch({ effects: setDiagnosticsEffect.of({ source, diagnostics }) });
}

/**
 * The absolute offset of a diagnostic's start (1-based line/column → UTF-16
 * offset against `docText`), or null when it has no span. Shares the same pure
 * mapping as `diagnosticsToRanges`.
 */
export function diagnosticToPos(docText: string, d: Diagnostic): number | null {
  if (!d.span) return null;
  const lineStarts = lineStartOffsets(docText);
  return posToOffset(d.span.start.line, d.span.start.column, lineStarts, docText.length);
}

/**
 * Move the cursor to an absolute UTF-16 offset, scroll it into view, and focus
 * the editor — the "click an outline heading to jump" affordance (#12.7). The
 * offset is clamped into the live document, so a stale offset never throws.
 * No-op for a null view, so a caller can wire it unconditionally.
 */
export function jumpToOffset(view: EditorView | null, offset: number): void {
  if (!view) return;
  const pos = Math.max(0, Math.min(offset, view.state.doc.length));
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  view.focus();
}
