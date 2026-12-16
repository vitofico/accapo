import { useMemo, useRef, useState } from "react";
import { parseHeadings } from "./doc-stats.js";
import "./doc-stats.css";
import "./navigation-tools.css";
import type { PreviewSourceMap, PreviewRect } from "@galley/shared";
import { documentHeadings, type OutlineFile } from "./document-navigation.js";
import { evaluatedHeadings } from "./document-navigation.js";
import { parseSvgTextRuns } from "@galley/compiler";

/**
 * Document outline navigator (roadmap #12.7). Extracted from the old DocStats
 * card block: the heading list now lives on its own so it can dock in the rail
 * (ProjectApp) or collapse behind the status strip's toggle (single-file shell)
 * instead of occupying the center column. PRESENTATIONAL: source in, clicks out.
 */
export interface DocOutlineProps {
  /** The current document source text. */
  source: string;
  /**
   * Called with a heading's absolute UTF-16 offset when its outline entry is
   * clicked, so the host can move/scroll the editor to that position.
   */
  onJump?: (offset: number) => void;
  files?: OutlineFile[];
  sourceMap?: PreviewSourceMap;
  renderedSvg?: string | null;
  stale?: boolean;
  onPageJump?: (rect: PreviewRect) => void;
  onSourceJump?: (fileId: string, offset: number) => void;
}

export function DocOutline({ source, onJump, files, sourceMap, renderedSvg, stale, onPageJump, onSourceJump }: DocOutlineProps) {
  const headings = useMemo(() => parseHeadings(source), [source]);
  const projectHeadings = useMemo(() => files ? documentHeadings(files, sourceMap) : null, [files, sourceMap]);
  const evaluated = useMemo(() => sourceMap?.document && files ? evaluatedHeadings(sourceMap, parseSvgTextRuns(renderedSvg), files) : null, [sourceMap, renderedSvg, files]);
  const all: Array<{ title: string; level: number; offset?: number; fileId?: string; path?: string; page?: number; rect?: PreviewRect }> = evaluated?.map(heading => ({
    title: heading.title, level: heading.level,
    ...(heading.page !== undefined ? { page: heading.page } : {}), ...(heading.rect ? { rect: heading.rect } : {}),
    ...(heading.source ? { fileId: heading.source.fileId, path: heading.source.path, offset: heading.source.offset } : {}),
  })) ?? projectHeadings ?? headings;

  const [query, setQuery] = useState("");
  const [topOnly, setTopOnly] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLowerCase();
  const top = all.reduce((min, heading) => Math.min(min, heading.level), Infinity);
  const visible = all.filter(h => (!topOnly || h.level === top)
    && (h.title.toLowerCase().includes(needle) || !!h.path?.toLowerCase().includes(needle)));
  const canJump = (h: typeof all[number]) => !!((h.rect && onPageJump)
    || (h.offset !== undefined && ((h.fileId && onSourceJump) || onJump)));
  const jump = (h: typeof all[number]) => {
    if (h.rect && onPageJump) onPageJump(h.rect);
    else if (h.fileId && onSourceJump && h.offset !== undefined) onSourceJump(h.fileId, h.offset);
    else if (h.offset !== undefined) onJump?.(h.offset);
  };
  return (
    <nav className="doc-outline" data-testid="doc-outline" aria-label="Document outline">
      {files && <p className="doc-outline-help">{evaluated ? "Evaluated document headings" : sourceMap ? "Rendered source headings" : "Source outline — page mapping unavailable"}{stale ? " · stale preview" : ""}. {evaluated ? "Page and source destinations appear only when uniquely matched." : "Generated headings may be absent."}</p>}
      {all.length > 0 && <div className="nav-tools">
        <input ref={input} type="search" aria-label="Filter headings" placeholder="Heading or file…" value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            const first = visible.find(canJump);
            if (first) jump(first);
          }}/>
        {(topOnly || all.some(h => h.level !== top)) && <label>
          <input type="checkbox" checked={topOnly} onChange={event => setTopOnly(event.target.checked)}/> Top level
        </label>}
        <span role="status">{visible.length} of {all.length} headings</span>
        {(query || topOnly) && <button className="nav-action" type="button" onClick={() => {
          setQuery("");
          setTopOnly(false);
          input.current?.focus();
        }}>Show all</button>}
      </div>}
      {visible.length === 0 ? (
        <div className="doc-outline-empty" data-testid="doc-outline-empty">
          {all.length ? "No headings match these filters." : "No headings yet. Start a line with = Title to add one."}
        </div>
      ) : (
        <ul className="doc-outline-list">
          {visible.map((h, i) => (
            <li key={`${h.offset}-${i}`}>
              <button
                type="button"
                className="doc-outline-item"
                data-testid="doc-outline-item"
                data-level={h.level}
                style={{ paddingLeft: `${0.45 + Math.min(6, h.level - 1) * 0.75}rem` }}
                title={h.title}
                aria-label={`${h.title}, level ${h.level}${h.page !== undefined ? `, page ${h.page + 1}` : ""}`}
                disabled={!canJump(h)}
                onClick={() => jump(h)}
              >
                {h.title}
                {h.page !== undefined && <span> · p. {h.page + 1}</span>}
              </button>
              {h.fileId && onSourceJump && <button type="button" className="doc-outline-source"
                aria-label={`Open source for ${h.title} in ${h.path}`} onClick={() => onSourceJump(h.fileId!, h.offset!)}>Source</button>}
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
