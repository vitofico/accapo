/** Dock zoom outside the scrolling proof. The percentage resets to actual size. */
import { ZOOM_MIN, ZOOM_MAX } from "./preview-zoom.js";
import { useEffect, useRef, useState } from "react";
import "./preview-zoom.css";

export interface ZoomPillProps {
  zoom: number;
  atActual: boolean;
  canZoomOut: boolean;
  canZoomIn: boolean;
  onManual: (value: number) => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFit: () => void;
  onActualSize: () => void;
  onFitPage?: () => void;
  mode?: "manual" | "fit-width" | "fit-page";
}

export function ZoomPill({
  zoom,
  atActual,
  canZoomOut,
  canZoomIn,
  onManual,
  onZoomOut,
  onZoomIn,
  onFit,
  onActualSize,
  onFitPage,
  mode,
}: ZoomPillProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const exact = useRef<HTMLInputElement>(null);
  const editing = draft !== null;
  useEffect(() => {
    if (editing) {
      exact.current?.focus();
      exact.current?.select();
    }
  }, [editing]);
  function finish(value?: number) {
    if (value !== undefined) onManual(value);
    setDraft(null);
    trigger.current?.focus();
  }
  return (
    <div
      className="preview-zoom-bar"
      role="toolbar"
      aria-label="Preview zoom"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        if (editing) {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish();
          }
          return;
        }
        if (event.key === "+" && canZoomIn) onZoomIn();
        else if (event.key === "-" && canZoomOut) onZoomOut();
        else if (event.key === "0") onActualSize();
        else return;
        event.preventDefault();
      }}
    >
      <button
        type="button"
        className="preview-zoom-btn"
        onClick={onZoomOut}
        disabled={!canZoomOut}
        aria-label="Zoom out"
        title={canZoomOut ? "Zoom out (−)" : `Minimum manual zoom · ${ZOOM_MIN}%`}
      >
        −
      </button>
      <button
        type="button"
        className="preview-zoom-btn preview-zoom-reset"
        onClick={onActualSize}
        disabled={atActual}
        aria-label="Zoom level — click for actual size"
        title="Actual size (100%) · 0"
      >
        <span
          className="preview-zoom-level"
          aria-live="polite"
          data-testid="preview-zoom-level"
        >
          {Math.round(zoom)}%
        </span>
      </button>
      <button
        type="button"
        className="preview-zoom-btn"
        onClick={onZoomIn}
        disabled={!canZoomIn}
        aria-label="Zoom in"
        title={canZoomIn ? "Zoom in (+)" : `Maximum zoom · ${ZOOM_MAX}%`}
      >
        +
      </button>
      <span className="preview-zoom-sep" aria-hidden="true" />
      <button
        type="button"
        className="preview-zoom-btn"
        onClick={onFit}
        aria-label="Fit width"
        aria-pressed={mode === "fit-width"}
        title="Fit width"
      >
        Width
      </button>
      {onFitPage && <button type="button" className="preview-zoom-btn" aria-label="Fit page"
        aria-pressed={mode === "fit-page"} onClick={onFitPage}><span className="zoom-whole">Whole page</span><span className="zoom-short">Page</span></button>}
      <button type="button" className="preview-zoom-btn" ref={trigger}
        aria-label="Custom zoom" title="Custom zoom" aria-expanded={editing}
        onClick={() => setDraft(editing ? null : String(Math.max(ZOOM_MIN, Math.round(zoom))))}>…</button>
      <span className="sr-only" role="status">{mode === "fit-width" ? "Fitting width" :
        mode === "fit-page" ? "Fitting whole page" : "Manual zoom"}</span>
      {draft !== null && <form className="proof-zoom-edit" onSubmit={event => {
        event.preventDefault();
        finish(Number(draft));
      }}>
        <label>Zoom ({ZOOM_MIN}–{ZOOM_MAX}%)
          <input ref={exact} type="number" inputMode="numeric" min={ZOOM_MIN} max={ZOOM_MAX}
            required value={draft} onChange={event => setDraft(event.target.value)} />
        </label>
        <button type="submit" className="preview-zoom-btn">Apply</button>
        <button type="button" className="preview-zoom-btn" onClick={() => finish()}>Cancel</button>
        <div className="proof-presets">
          {[75, 100, 125, 150, 200].map(level =>
            <button type="button" key={level} className="preview-zoom-btn"
              onClick={() => finish(level)}>{level}%</button>)}
        </div>
      </form>}
    </div>
  );
}
