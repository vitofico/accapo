/**
 * `VersionCompare` — a READ-ONLY view of the difference between two saved
 * versions (#12.6 compare). It renders a `VersionComparison` (computed by the
 * pure `compareVersionTrees` helper) as a per-file line diff. Deliberately NOT
 * built on `DiffReview` (which carries Accept/Reject semantics): comparing two
 * historical versions is inspection only — there is no apply surface here. The
 * coordinator materializes both version trees and hands the comparison in; this
 * component holds no store/CRDT logic.
 */
import { useState, useMemo } from "react";
import type { VersionComparison, VersionFileDiff } from "../version-compare.js";
import { diffLines } from "../version-compare.js";

export interface VersionCompareProps {
  comparison: VersionComparison;
  /** Human labels for the two compared versions (older → newer). */
  baseLabel: string;
  otherLabel: string;
}

const STATUS_LABEL: Record<VersionFileDiff["status"], string> = {
  added: "added",
  removed: "removed",
  modified: "modified",
  unchanged: "unchanged",
};

function FileDiff({
  diff,
  open,
  toggle,
}: {
  diff: VersionFileDiff;
  open: boolean;
  toggle: () => void;
}) {
  const ops = useMemo(
    () =>
      open && diff.status === "modified"
        ? diffLines(diff.baseText ?? "", diff.otherText ?? "")
        : [],
    [open, diff],
  );
  const content = diff.otherText ?? diff.baseText;
  return (
    <li
      className={`vcompare-file vcompare-${diff.status}`}
      data-testid="vcompare-file"
      data-path={diff.path}
    >
      <button
        type="button"
        className="vcompare-file-head"
        data-testid="vcompare-file-head"
        aria-expanded={open}
        onClick={toggle}
      >
        <span className={`vcompare-badge vcompare-badge-${diff.status}`}>
          {STATUS_LABEL[diff.status]}
        </span>
        <span className="vcompare-path">{diff.path}</span>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open &&
        diff.status !== "modified" &&
        (content ? (
          <pre tabIndex={0} className="vcompare-diff">
            {content}
          </pre>
        ) : (
          <small>Empty file</small>
        ))}
      {open && diff.status === "modified" && (
        <>
          <small>
            {ops.filter((op) => op.type === "add").length} lines added ·{" "}
            {ops.filter((op) => op.type === "del").length} removed
          </small>
          <pre
            tabIndex={0}
            className="vcompare-diff"
            data-testid="vcompare-diff"
          >
            {ops.map((op, i) => (
              <div key={i} className={`vcompare-line vcompare-line-${op.type}`}>
                <span className="vcompare-gutter">
                  {op.type === "add" ? "+" : op.type === "del" ? "−" : " "}
                </span>
                {op.text}
              </div>
            ))}
          </pre>
        </>
      )}
    </li>
  );
}

export function VersionCompare({
  comparison,
  baseLabel,
  otherLabel,
}: VersionCompareProps) {
  const { files, summary } = comparison;
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [wrap, setWrap] = useState(true);
  const [expanded, setExpanded] = useState<Map<string, boolean>>(
    () => new Map(),
  );
  const visible = files.filter(
    (file) =>
      file.path.toLowerCase().includes(query.trim().toLowerCase()) &&
      (status === "all" ||
        status === file.status ||
        (status === "changed" && file.status !== "unchanged")),
  );
  function expand(show: boolean) {
    setExpanded((previous) => {
      const next = new Map(previous);
      for (const file of visible) next.set(file.path, show);
      return next;
    });
  }
  return (
    <section
      className="vcompare"
      data-testid="version-compare"
      aria-label="Compare versions"
    >
      <header className="vcompare-header">
        <span className="vcompare-title">
          Comparing <strong>{baseLabel}</strong> → <strong>{otherLabel}</strong>
        </span>
        <span className="vcompare-summary" data-testid="vcompare-summary">
          {summary.added} added · {summary.removed} removed · {summary.modified}{" "}
          modified · {summary.unchanged} unchanged
        </span>
      </header>
      {files.length === 0 ? (
        <div className="vcompare-empty" data-testid="vcompare-empty">
          No files to compare.
        </div>
      ) : (
        <>
          <div className="history-tools">
            <input
              type="search"
              aria-label="Filter by file path"
              placeholder="Filter by file path"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <select
              aria-label="File changes"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="all">All files</option>
              <option value="changed">
                Changed ({files.length - summary.unchanged})
              </option>
              {Object.values(STATUS_LABEL).map((label) => (
                <option value={label} key={label}>
                  {label}
                </option>
              ))}
            </select>
            <label>
              <input
                type="checkbox"
                checked={wrap}
                onChange={(event) => setWrap(event.target.checked)}
              />
              Wrap lines
            </label>
            <button
              type="button"
              disabled={!visible.length}
              onClick={() => expand(true)}
            >
              Expand visible
            </button>
            <button
              type="button"
              disabled={!visible.length}
              onClick={() => expand(false)}
            >
              Collapse visible
            </button>
            <small role="status">
              {visible.length
                ? `${visible.length} of ${files.length} files`
                : "No files match"}
            </small>
            {(query || status !== "all") && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setStatus("all");
                }}
              >
                Reset filters
              </button>
            )}
          </div>
          <ul className="vcompare-files" data-wrap={wrap}>
            {visible.map((diff) => {
              const open =
                expanded.get(diff.path) ?? diff.status === "modified";
              return (
                <FileDiff
                  key={diff.path}
                  diff={diff}
                  open={open}
                  toggle={() =>
                    setExpanded((previous) =>
                      new Map(previous).set(diff.path, !open),
                    )
                  }
                />
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
