import { useEffect, useRef, useState } from "react";
import { useFocusTrap } from "./use-focus-trap.js";
import { isFreeEscape } from "./escape-key.js";
import { DEFAULT_PREFS, type EditorPrefs as EditorPrefsValue } from "../editor-prefs.js";
import "./editor-prefs-panel.css";

/**
 * Editor preferences panel (roadmap #11.5-UI) — the missing UI for the
 * already-persisted prefs capability in `editor-prefs.ts`.
 *
 * PRESENTATIONAL + CONTROLLED: it reflects the `prefs` prop and emits patches
 * via `onChange`; it holds no internal prefs state and runs no module-scope
 * side effects. The coordinator mounts it and wires it to the live editor
 * (remount-on-change) during the integration sweep — this file mounts nowhere
 * itself. Dialog/Escape/backdrop behaviour mirrors `CommandSheet.tsx`.
 */

/**
 * Font-size bounds, mirroring the editor core's normalize() in
 * `editor-prefs.ts` (which clamps to [8, 32]). Re-declared here — those module
 * constants are private — so the panel hands the parent a value the core will
 * accept verbatim.
 */
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 32;

/** Step used by the +/- font-size steppers. */
const FONT_SIZE_STEP = 0.5;

/**
 * Clamp an arbitrary number (including NaN / ±Infinity from an empty or
 * malformed number input) into the editor's valid [8, 32] range. Non-finite
 * input falls back to the minimum, except +Infinity which saturates to the max.
 */
export function clampFontSize(n: number): number {
  if (Number.isNaN(n)) return FONT_SIZE_MIN;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, n));
}

/**
 * The typed text stays as it is until it names a size in range, so "14" can be
 * typed one digit at a time. Leaving the field or Enter clamps what is there; an
 * empty field keeps the current size.
 */
function FontSizeInput({ size, onSize }: { size: number; onSize: (size: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const typed = Number.parseFloat(draft ?? "");
    if (!Number.isNaN(typed)) onSize(clampFontSize(typed));
    setDraft(null);
  };
  return (
    <input
      id="editor-prefs-font-size"
      data-testid="editor-prefs-font-size"
      className="editor-prefs-font-size"
      type="number"
      aria-describedby="editor-font-limits"
      min={FONT_SIZE_MIN}
      max={FONT_SIZE_MAX}
      step={FONT_SIZE_STEP}
      value={draft ?? size}
      onChange={(event) => {
        setDraft(event.currentTarget.value);
        const typed = event.currentTarget.valueAsNumber;
        if (typed === clampFontSize(typed)) onSize(typed);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

export interface EditorPrefsProps {
  prefs: EditorPrefsValue;
  onChange: (patch: Partial<EditorPrefsValue>) => void;
  open: boolean;
  onClose: () => void;
  /**
   * Rail & Islands (#19.2): when true the panel renders as a DOCKED card (no
   * fixed backdrop, no modal dialog semantics) inside the shell's dock host.
   * Default false — the modal presentation is byte-for-byte unchanged.
   */
  docked?: boolean;
  /**
   * Unified settings (#19.7): when true the prefs rows render INLINE inside a
   * host surface (the /settings Editor card) — no chrome of their own (no
   * header/close, no backdrop, no Escape binding; the page owns the framing).
   * The controls and their testids are byte-for-byte the panel's.
   */
  embedded?: boolean;
}

export function EditorPrefs({ prefs, onChange, open, onClose, docked, embedded }: EditorPrefsProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(dialogRef, open && !docked && !embedded);
  useEffect(() => {
    if (open && !docked && !embedded) closeRef.current?.focus();
  }, [open, docked, embedded]);
  useEffect(() => {
    if (!open || embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if (isFreeEscape(e)) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, embedded]);

  if (!open) return null;

  const setFontSize = (n: number) => onChange({ fontSize: clampFontSize(n) });

  const panel = (
      <div
        className={`editor-prefs${docked ? " editor-prefs--docked" : ""}${embedded ? " editor-prefs--embedded" : ""}`}
        data-testid="editor-prefs"
        onClick={(e) => e.stopPropagation()}
      >
        {!embedded && (
          <header className="editor-prefs-header">
            <h2 className="editor-prefs-title">Editor preferences</h2>
            <button
              type="button"
              ref={closeRef}
              className="editor-prefs-close"
              aria-label="Close"
              onClick={onClose}
            >
              ✕
            </button>
          </header>
        )}

        <div className="editor-prefs-body">
          <div className="editor-prefs-row">
            <label className="editor-prefs-label" htmlFor="editor-prefs-font-size">
              Font size
            </label>
            <div className="editor-prefs-stepper">
              <button
                type="button"
                className="editor-prefs-step"
                aria-label="Decrease font size"
                disabled={prefs.fontSize <= FONT_SIZE_MIN}
                onClick={() => setFontSize(prefs.fontSize - FONT_SIZE_STEP)}
              >
                −
              </button>
              <FontSizeInput size={prefs.fontSize} onSize={setFontSize} />
              <button
                type="button"
                className="editor-prefs-step"
                aria-label="Increase font size"
                disabled={prefs.fontSize >= FONT_SIZE_MAX}
                onClick={() => setFontSize(prefs.fontSize + FONT_SIZE_STEP)}
              >
                +
              </button>
              <span className="editor-prefs-unit">px</span>
            </div>
          </div>

          <div className="editor-prefs-row editor-size-help">
            <span id="editor-font-limits">{FONT_SIZE_MIN}–{FONT_SIZE_MAX} px · {FONT_SIZE_STEP} px steps</span>
            <button type="button" disabled={prefs.fontSize === DEFAULT_PREFS.fontSize}
              onClick={() => setFontSize(DEFAULT_PREFS.fontSize)}>
              Reset to {DEFAULT_PREFS.fontSize} px
            </button>
          </div>
          <div className="editor-prefs-row">
            <label className="editor-prefs-label" htmlFor="editor-prefs-wrap">
              Wrap long lines
            </label>
            <input
              id="editor-prefs-wrap"
              data-testid="editor-prefs-wrap"
              type="checkbox"
              checked={prefs.lineWrap}
              onChange={(e) => onChange({ lineWrap: e.currentTarget.checked })}
            />
          </div>
          <label className="editor-prefs-row editor-prefs-label">
            Show authorship
            <input type="checkbox" checked={!!prefs.showAuthorship}
              onChange={event => onChange({ showAuthorship: event.currentTarget.checked })} />
          </label>
        </div>
      </div>
  );
  if (docked || embedded) return panel;
  return (
    <div
      className="editor-prefs-backdrop"
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Editor preferences"
      onClick={onClose}
    >
      {panel}
    </div>
  );
}
