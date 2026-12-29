import { diffLines, type Change, type LinesOptions } from "diff";
import { useMemo, useState } from "react";
import { ui } from "../ui-locale.js";
import { wordDiff } from "./word-diff.js";

/**
 * The time and memory of a line diff grow with the square of the number of
 * changed lines, so two long unrelated texts could hold or crash the page. The
 * installed types do not know `timeout`, nor that it makes the diff undefined.
 */
const LIMITS: LinesOptions & { timeout: number } = { timeout: 1_000 };
const boundedLineDiff = (base: string, next: string) =>
  diffLines(base, next, LIMITS) as Change[] | undefined;

/**
 * The unified line-diff VIEW (base → next), extracted from {@link DiffReview} so
 * it can be reused without the Accept/Reject controls — a multi-file proposal
 * card (McpFileProposals) renders one read-only DiffBody per file op and carries
 * a SINGLE card-level Accept/Reject (the change set is atomic). The diff is a
 * view only; Accept re-applies the edit blocks conflict-aware in the caller.
 */
export function DiffBody({
  base,
  next,
  context,
  counts,
}: {
  base: string;
  next: string;
  /** Maximum unchanged lines to show on either side of an edit. */
  context?: number;
  /** Say how many lines were added and removed. */
  counts?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const [words, setWords] = useState(true);
  const parts = useMemo(() => {
    const diff = boundedLineDiff(base, next);
    return diff?.map((part, index) => {
      const lines = part.value.replace(/\n$/, "").split("\n");
      const leading = index === 0 ? 0 : (context ?? 0);
      const trailing = index === diff.length - 1 ? 0 : (context ?? 0);
      const hidden =
        context === undefined || part.added || part.removed
          ? 0
          : Math.max(0, lines.length - leading - trailing);
      return { ...part, lines, leading, trailing, hidden };
    });
  }, [base, next, context]);
  if (!parts)
    return (
      <>
        <p role="note">{ui("Too different to show line by line.")}</p>
        <strong>{ui("Before")}</strong>
        <pre tabIndex={0} className="diff-body">{base}</pre>
        <strong>{ui("After")}</strong>
        <pre tabIndex={0} className="diff-body">{next}</pre>
      </>
    );
  const total = (kind: "added" | "removed") =>
    parts.reduce((sum, part) => sum + (part[kind] ? part.lines.length : 0), 0);
  return (
    <>
      {counts && (
        <small>
          {total("added")} lines added · {total("removed")} removed
        </small>
      )}
      <button type="button" className="diff-context-toggle" aria-pressed={words} onClick={() => setWords(value => !value)}>
        {words ? "Word highlights on" : "Line diff only"}
      </button>
      {parts.some((part) => part.hidden > 0) && (
        <button
          type="button"
          className="diff-context-toggle"
          aria-expanded={showAll}
          onClick={() => setShowAll((visible) => !visible)}
        >
          {showAll ? "Hide unchanged lines" : "Show unchanged lines"}
        </button>
      )}
      <pre tabIndex={0} className="diff-body">
        {parts.map((part, i) => {
          const cls = part.added
            ? "diff-add"
            : part.removed
              ? "diff-del"
              : "diff-ctx";
          const sign = part.added ? "+" : part.removed ? "-" : " ";
          const lines =
            showAll || part.hidden === 0
              ? part.lines
              : [
                  ...part.lines.slice(0, part.leading),
                  null,
                  ...part.lines.slice(part.lines.length - part.trailing),
                ];
          return lines.map((line, j) =>
            line === null ? (
              <span key={`${i}-${j}`} className="diff-ellipsis">
                … {part.hidden} unchanged {part.hidden === 1 ? "line" : "lines"}{" "}
                …{"\n"}
              </span>
            ) : (
              <span key={`${i}-${j}`} className={cls}>
                {sign} {words && (part.added || part.removed) ? (() => {
                  const pair = part.removed ? parts[i + 1] : parts[i - 1];
                  const counterpart = pair && (part.removed ? pair.added : pair.removed) ? pair.lines[j] ?? "" : "";
                  return wordDiff(part.removed ? line : counterpart, part.added ? line : counterpart,
                    part.removed ? "before" : "after").map((segment, index) => segment.changed
                      ? part.removed ? <del className="diff-word-del" key={index}><span className="sr-only">Deleted: </span>{segment.text}</del>
                        : <ins className="diff-word-add" key={index}><span className="sr-only">Inserted: </span>{segment.text}</ins>
                      : <span key={index}>{segment.text}</span>);
                })() : line}
                {"\n"}
              </span>
            ),
          );
        })}
      </pre>
    </>
  );
}
