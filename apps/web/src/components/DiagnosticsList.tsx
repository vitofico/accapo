import { useRef, useState } from "react";
import "./navigation-tools.css";
import type { Diagnostic } from "@galley/shared";
import { quickFixAvailable } from "./quick-fix.js";
import { explainAvailable } from "./explain-error.js";

/**
 * `DiagnosticsList` — the shared presentational diagnostics `<ul>` rendered under
 * the preview in BOTH shells (single-file `App` and the `ProjectApp` shell). It
 * was duplicated byte-for-byte in both; extracting it keeps the markup (every
 * `data-testid`, class, and asserted string) identical while DRYing the wiring.
 *
 * Purely presentational: the parent owns the diagnostics array and the three
 * actions (jump-to-source, quick-fix, explain). Renders NOTHING when empty, so a
 * shell with no diagnostics is byte-for-byte unchanged.
 */
export interface DiagnosticsListProps {
  diagnostics: Diagnostic[];
  /** Jump the editor to a located diagnostic (no-op when it has no span). */
  onJump: (d: Diagnostic) => void;
  /** Quick-fix a diagnostic via the agent (only shown when available). */
  available?: (d: Diagnostic) => boolean;
  onQuickFix: (d: Diagnostic) => void;
  /** Explain a diagnostic via the agent (only shown when available). */
  onExplain: (d: Diagnostic) => void;
}

export function DiagnosticsList(props: DiagnosticsListProps) {
  return props.diagnostics.length ? <DiagnosticResults {...props} /> : null;
}

function DiagnosticResults({
  diagnostics,
  onJump,
  onQuickFix,
  available = () => true,
  onExplain,
}: DiagnosticsListProps) {
  const [query, setQuery] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [copy, setCopy] = useState<{
    diagnostics: Diagnostic[];
    message: string;
  } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLowerCase();
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.length - errors;
  const filtered = diagnostics.filter(
    (d) =>
      (!errorsOnly || d.severity === "error") &&
      [d.path, d.message, ...(d.hints ?? [])].some((value) =>
        value?.toLowerCase().includes(needle),
      ),
  );
  const copyShown = async () => {
    const text = filtered
      .map((d) =>
        [
          [
            d.path,
            d.span && `${d.span.start.line}:${d.span.start.column}`,
            `${d.severity}: ${d.message}`,
          ]
            .filter(Boolean)
            .join(" "),
          ...(d.hints ?? []),
        ].join("\n"),
      )
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopy({
        diagnostics,
        message: `Copied ${filtered.length} to clipboard`,
      });
    } catch {
      setCopy({
        diagnostics,
        message: "Copy failed. Select message text to copy manually.",
      });
    }
  };
  return (
    <section
      className="diagnostics"
      data-testid="diagnostics"
      aria-label="Diagnostics"
    >
      <div className="nav-tools">
        <span role="status">
          {errors} {errors === 1 ? "error" : "errors"} · {warnings}{" "}
          {warnings === 1 ? "warning" : "warnings"}
        </span>
        <button
          type="button"
          className="nav-action"
          disabled={!filtered.length}
          onClick={() => void copyShown()}
        >
          Copy shown
        </button>
        {(diagnostics.length > 1 || query || errorsOnly) && (
          <>
            <input
              ref={input}
              type="search"
              aria-label="Filter diagnostics"
              placeholder="Message, hint or file…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setCopy(null);
              }}
            />
            {(warnings > 0 || errorsOnly) && (
              <label>
                <input
                  type="checkbox"
                  checked={errorsOnly}
                  onChange={(event) => {
                    setErrorsOnly(event.target.checked);
                    setCopy(null);
                  }}
                />{" "}
                Errors only
              </label>
            )}
            {(query || errorsOnly) && (
              <button
                type="button"
                className="nav-action"
                onClick={() => {
                  setQuery("");
                  setErrorsOnly(false);
                  setCopy(null);
                  input.current?.focus();
                }}
              >
                Reset filters
              </button>
            )}
          </>
        )}
        {copy?.diagnostics === diagnostics && (
          <span role="status">{copy.message}</span>
        )}
      </div>
      {!filtered.length && <span role="status">No matching diagnostics.</span>}
      <ul>
        {filtered.map((d, i) => (
          <li key={i} className={`diag diag-${d.severity}`}>
            <button
              type="button"
              className="diag-jump"
              data-testid="diagnostic"
              disabled={!d.span || !available(d)}
              title={
                d.span && available(d) ? "Jump to this location" : undefined
              }
              onClick={() => onJump(d)}
            >
              {d.path && <bdi>{d.path} </bdi>}
              {d.span ? `${d.span.start.line}:${d.span.start.column} ` : ""}
              {d.severity}: {d.message}
            </button>
            {(!d.span || !available(d)) && (
              <small>
                {!d.span ? "No source location" : "Source unavailable"}
              </small>
            )}
            {d.hints?.map((hint, index) => (
              <div key={index} className="diag-hint">
                Hint · {hint}
              </div>
            ))}
            {quickFixAvailable(d) && (
              <button
                type="button"
                className="diag-quickfix"
                data-testid="quick-fix"
                disabled={!available(d)}
                title="Ask the agent to fix this"
                aria-label={`Quick-fix: ${d.message}`}
                onClick={() => onQuickFix(d)}
              >
                💡 Fix
              </button>
            )}
            {explainAvailable(d) && (
              <button
                type="button"
                className="diag-quickfix diag-explain"
                data-testid="explain-error"
                disabled={!available(d)}
                title="Ask the agent to explain this error"
                aria-label={`Explain: ${d.message}`}
                onClick={() => onExplain(d)}
              >
                🎓 Explain
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
