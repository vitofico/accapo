import { useMemo, useState } from "react";
import { renderedProjectText, COUNT_RULES, displayCounts } from "./manuscript-count.js";
import { uiLocale } from "../ui-locale.js";
import { readingTimeMinutes, countFiguresAndTables } from "./doc-stats.js";
import "./doc-stats.css";

/**
 * Document status strip (roadmap #12.7, restyled). Replaces the four-card metric
 * grid that used to sit below the preview — that block was too invasive for the
 * center column, so the metrics collapse to one quiet line pinned at the pane's
 * foot, and the outline moved behind the trailing toggle (it docks in the rail
 * on the project shell). PRESENTATIONAL: source in, one callback out.
 */
export interface DocStatusBarProps {
  /** The current document source text. */
  source: string;
  /** Compiled page count, when the preview knows it. */
  pageCount?: number;
  /**
   * Open the document outline. The project shell docks the outline in the rail;
   * the single-file shell toggles an inline panel. Omit to hide the toggle.
   */
  onShowOutline?: () => void;
  /** Whether the outline is currently shown (drives the toggle's pressed state). */
  outlineOpen?: boolean;
  selection?: string;
  renderedSvg?: string | null;
  renderFresh?: boolean;
}

function formatReadingTime(minutes: number): string {
  if (minutes <= 0) return "0 min";
  return `${minutes} min`;
}

export function DocStatusBar({ source, pageCount, onShowOutline, outlineOpen, selection = "", renderedSvg, renderFresh = true }: DocStatusBarProps) {
  const [scope, setScope] = useState<"source" | "selection" | "rendered">("source");
  const [languageAware, setLanguageAware] = useState(false);
  const rendered = useMemo(() => scope === "rendered" ? renderedProjectText(renderedSvg ?? null) : "", [renderedSvg, scope]);
  const measured = scope === "rendered" ? rendered : scope === "selection" ? selection : source;
  const { words, chars, readingTime, figures, tables } = useMemo(() => {
    const counts = displayCounts(measured, languageAware, uiLocale);
    const ft = countFiguresAndTables(scope === "rendered" ? source : measured);
    return {
      ...counts,
      readingTime: readingTimeMinutes(counts.words),
      figures: scope === "rendered" ? 0 : ft.figures,
      tables: scope === "rendered" ? 0 : ft.tables,
    };
  }, [measured, source, scope, languageAware]);
  const rule = COUNT_RULES[scope] + (languageAware
    ? " Language-aware estimate of words and visible characters (graphemes)."
    : " Words separated by whitespace. Characters counted as Unicode code points.");

  return (
    <div className="doc-statusbar" data-testid="doc-stats" aria-label="Document statistics">
      {scope === "rendered" && !renderFresh && <span className="doc-count-stale" role="status">Stale count</span>}
      <details className="doc-count-help">
        <summary>{languageAware ? "Language estimate" : scope === "source" ? "Count options" : scope === "selection" ? "Selection" : "Rendered project"}</summary>
        <label className="doc-count-scope">
          Count
          <select aria-label="Word count scope" value={scope} title={rule}
            onChange={event => setScope(event.target.value as typeof scope)}>
            <option value="source">Active source</option>
            <option value="selection">Selection</option>
            {renderedSvg !== undefined && <option value="rendered">Rendered project{renderFresh ? "" : " (stale)"}</option>}
          </select>
        </label>
        <p>{rule}</p>
        {typeof Intl.Segmenter === "function" ? (
          <label><input type="checkbox" checked={languageAware} onChange={(event) => setLanguageAware(event.target.checked)} />
            Language-aware estimate
          </label>
        ) : <p>This browser lacks language-aware counting. Using whitespace and code points.</p>}
      </details>
      <dl className="doc-statusbar-metrics">
        <div className="doc-statusbar-metric" data-testid="doc-stats-words">
          <dt>words</dt>
          <dd>{words.toLocaleString(uiLocale)}</dd>
        </div>
        <div className="doc-statusbar-metric" data-testid="doc-stats-chars">
          <dt>characters</dt>
          <dd>{chars.toLocaleString(uiLocale)}</dd>
        </div>
        <div className="doc-statusbar-metric" data-testid="doc-stats-reading-time">
          <dt>read</dt>
          <dd>{formatReadingTime(readingTime)}</dd>
        </div>
        {pageCount != null && (
          <div className="doc-statusbar-metric" data-testid="doc-stats-pages">
            <dt>{pageCount === 1 ? "page" : "pages"}</dt>
            <dd>{pageCount.toLocaleString(uiLocale)}</dd>
          </div>
        )}
        {figures > 0 && (
          <div className="doc-statusbar-metric" data-testid="doc-stats-figures">
            <dt>{figures === 1 ? "figure" : "figures"}</dt>
            <dd>{figures.toLocaleString(uiLocale)}</dd>
          </div>
        )}
        {tables > 0 && (
          <div className="doc-statusbar-metric" data-testid="doc-stats-tables">
            <dt>{tables === 1 ? "table" : "tables"}</dt>
            <dd>{tables.toLocaleString(uiLocale)}</dd>
          </div>
        )}
      </dl>
      {onShowOutline && (
        <button
          type="button"
          className="doc-statusbar-outline"
          data-testid="doc-outline-toggle"
          aria-label="Outline"
          aria-pressed={outlineOpen ?? false}
          title="Outline — jump to a heading"
          onClick={onShowOutline}
        >
          <span aria-hidden="true">❡</span> Outline
        </button>
      )}
    </div>
  );
}
