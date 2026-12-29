import { readerLanguage } from "../ui-locale.js";
import { readerMatches } from "./proof-tools.js";
import { useMemo, useState, useRef, useEffect } from "react";
import { parseSvgTextRuns, lookupSourceAtPoint } from "@galley/compiler";
import type { PreviewSourceMap, SourceLineCol } from "@galley/shared";
import {
  documentHeadings,
  evaluatedHeadings,
  type OutlineFile,
} from "./document-navigation.js";
import { evaluatedTableRows } from "./evaluated-tables.js";

/** Honest selectable rendered text, with mapped source headings where available.
 * It does not invent table semantics or claim a guaranteed reading order. */
export function RenderedTextReader({
  svg,
  sourceMap,
  files,
  onSourceClick,
  onLeave,pageCount=0,
}: {
  pageCount?:number;
  svg: string;
  onLeave?: () => void;
  sourceMap?: PreviewSourceMap;
  files?: OutlineFile[];
  onSourceClick?: (pos: SourceLineCol & { filePath?: string }) => void;
}) {
  const language = useMemo(() => sourceMap ? readerLanguage(files) : undefined, [sourceMap, files]);
  const [showSources, setShowSources] = useState(false);
  const runs = useMemo(
    () => parseSvgTextRuns(svg).filter((run) => run.text.trim()),
    [svg],
  );
  const headings = useMemo(
    () => (files && sourceMap ? documentHeadings(files, sourceMap) : []),
    [files, sourceMap],
  );
  const evaluated = useMemo(
    () =>
      sourceMap?.document
        ? evaluatedHeadings(sourceMap, runs, files ?? [])
        : [],
    [sourceMap, runs, files],
  );
  const runHeadings = useMemo(
    () =>
      new Map(
        runs.map((run) => [
          run,
          headings.find(
            (heading) =>
              heading.page === run.page &&
              heading.rect &&
              Math.abs(heading.rect.y - run.rect.y) < 2 &&
              Math.abs(heading.rect.x - run.rect.x) < 3,
          ),
        ]),
      ),
    [runs, headings],
  );
  // Each lookup scans the whole source map, so nothing is looked up until the links show.
  const positions = useMemo(
    () =>
      new Map(
        showSources && sourceMap
          ? runs.map((run) => [
              run,
              lookupSourceAtPoint(sourceMap, {
                x: run.rect.x + run.rect.width / 2,
                y: run.rect.y + run.rect.height / 2,
              }),
            ])
          : [],
      ),
    [runs, sourceMap, showSources],
  );
  const tables = sourceMap?.document?.tables ?? [];
  const byPage=useMemo(()=>{
    let physicalPages=pageCount;
    const groups=new Map<number,typeof runs>();
    for(const run of runs){
      physicalPages=Math.max(physicalPages,run.page+1);
      const page=groups.get(run.page)??[];
      page.push(run);groups.set(run.page,page);
    }
    return Array.from({length:physicalPages},(_,i)=>groups.get(i)??[]);
  },[runs,pageCount]);
  const [query, setQuery] = useState("");
  const [sensitive, setSensitive] = useState(false);
  const [cursor, setCursor] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const mark = useRef<HTMLElement>(null);
  const article = useRef<HTMLElement>(null);
  const hits = useMemo(() => readerMatches(byPage, query, sensitive), [byPage, query, sensitive]);
  const count = Math.min(1000, hits.length);
  const index = cursor < count ? cursor : 0;
  const hit = hits[index];
  useEffect(() => {
    if (hit) mark.current?.scrollIntoView({ block: "center" });
  }, [hit]);
  function advance(step: number) {
    if (count) setCursor((index + step + count) % count);
  }
  function clearSearch() {
    setQuery("");
    setSensitive(false);
    setCursor(0);
    search.current?.focus({ preventScroll: true });
  }
  return (
    <article ref={article}
      className="rendered-text-reader"
      aria-label="Selectable rendered text"
    >
      <h2>Text reader</h2>
      {runs.length > 0 && (
        <div className="proof-find" role="search" aria-label="Rendered text">
          <input ref={search} type="search" maxLength={512} value={query} placeholder="Find in proof"
            aria-label="Find in proof" onChange={event => {
              setQuery(event.target.value);
              setCursor(0);
            }} onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Escape") clearSearch();
                else advance(event.shiftKey ? -1 : 1);
              }
            }} />
          {query && <>
            <button type="button" aria-label="Match case" title="Match case" aria-pressed={sensitive}
              onClick={() => { setSensitive(value => !value); setCursor(0); }}>Aa</button>
            <button type="button" aria-label="Previous proof match" title="Previous (Shift + Enter)"
              disabled={!count} onClick={() => advance(-1)}>↑</button>
            <button type="button" aria-label="Next proof match" title="Next (Enter)"
              disabled={!count} onClick={() => advance(1)}>↓</button>
            <button type="button" onClick={clearSearch}>Clear</button>
          </>}
          <button type="button" aria-label="Back to reader start" title="Back to reader start"
            onClick={() => article.current?.scrollIntoView({ block: "start" })}>Top</button>
          <span role="status">{query.trim() && (hit
            ? `${index + 1} of ${count}${hits.length > count ? "+" : ""} · Page ${hit.page + 1}`
            : "No match. Try a single word within one line.")}</span>
        </div>
      )}
      <div className="reader-actions">
        {onLeave && <button type="button" onClick={onLeave}>Exit text reader</button>}
        {onSourceClick && <button type="button" aria-pressed={showSources}
          onClick={() => setShowSources(value => !value)}>
          {showSources ? "Hide passage links" : "Show passage links"}
        </button>}
      </div>
      <p>
        Text comes from the rendered proof.{" "}
        {sourceMap?.document
          ? "Headings and tables are evaluated by Typst from the exact input."
          : "Headings use source-map matches; semantic tables are unavailable."}{" "}
        Reading order and equations may be incomplete in complex layouts;
        compare with the page.
      </p>
      {evaluated.length > 0 && (
        <section aria-label="Evaluated document headings">
          <h3>Document headings</h3>
          {evaluated.map((heading, index) => (
            <div key={index}>
              <div dir="auto" lang={language} role="heading" aria-level={Math.min(6, heading.level + 1)}>
                {heading.title}
              </div>
              {heading.source && onSourceClick && (
                <button
                  type="button"
                  onClick={() => {
                    const file = files?.find(
                      (file) => file.fileId === heading.source!.fileId,
                    );
                    const before =
                      file?.text.slice(0, heading.source!.offset) ?? "";
                    onSourceClick({
                      filePath: heading.source!.path,
                      line: before.split("\n").length,
                      column: before.length - (before.lastIndexOf("\n") + 1),
                    });
                  }}
                >
                  Open source for <bdi>{heading.title}</bdi>
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      {tables.length > 0 && (
        <section aria-label="Evaluated document tables">
          <h3>Tables</h3>
          {tables.map((table, index) => {
            const rows = evaluatedTableRows(table);
            return rows ? (
              <table key={index}>
                <caption>Table {index + 1} · evaluated content</caption>
                <tbody>
                  {rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.map((cell, cellIndex) =>
                        cell.header ? (
                          <th dir="auto" lang={language}
                            key={cellIndex}
                            scope="col"
                            colSpan={cell.colspan}
                            rowSpan={cell.rowspan}
                          >
                            {cell.text}
                          </th>
                        ) : (
                          <td dir="auto" lang={language}
                            key={cellIndex}
                            colSpan={cell.colspan}
                            rowSpan={cell.rowspan}
                          >
                            {cell.text}
                          </td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <section key={index}>
                <h4>Table {index + 1}</h4>
                <p>
                  Complex cell placement is not supported in this reader. Cell
                  text follows; compare with the visual table.
                </p>
                <ul>
                  {table.cells.map((cell, cellIndex) => (
                    <li key={cellIndex}>
                      {cell.header ? "Header: " : ""}
                      <bdi lang={language}>{cell.text}</bdi>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </section>
      )}
      {sourceMap?.document?.truncated && (
        <p role="status">
          Document metadata is capped. Some headings or table cells are omitted.
        </p>
      )}
      {runs.length === 0 && (
        <p role="status">
          This proof has no extractable text. Use the source editor or an
          accessible export.
        </p>
      )}
      {byPage.map((page,ordinal)=><section key={ordinal} data-reader-page={ordinal+1}>
        <h3>Page {ordinal+1}</h3>
        {!page.length&&<p>No selectable text on this page. Use Visual proof to inspect it.</p>}
        {page.map((run,index)=>{
        const content = hit?.page === ordinal && hit.run === index ? (
          <>{run.text.slice(0, hit.start)}<mark ref={mark}>{run.text.slice(hit.start, hit.end)}</mark>{run.text.slice(hit.end)}</>
        ) : run.text;
        const heading = runHeadings.get(run);
        const position = positions.get(run);
        return (
          <section key={index}>
            {heading ? (
              <div dir="auto" lang={language} role="heading" aria-level={Math.min(6, heading.level + 1)}>
                {content}
              </div>
            ) : (
              <p dir="auto" lang={language}>{content}</p>
            )}
            {position && onSourceClick && (
              <button
                type="button"
                className="reader-source"
                onClick={() => onSourceClick(position)}
                aria-label={`Open source for \u2068${run.text.slice(0, 60)}\u2069`}
              >
                Open source
              </button>
            )}
          </section>
        );
      })}
      </section>)}
    </article>
  );
}
