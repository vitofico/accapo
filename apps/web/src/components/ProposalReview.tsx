import { useEffect, useMemo, useRef, useState } from "react";
import { parseSvgTextRuns, type Compiler } from "@galley/compiler";
import type { Diagnostic, ProjectInput, RenderResult } from "@galley/shared";
import { initCompiler } from "../compiler-assets.js";
import {
  firstChangePassages,
  indexProofText,
  locateProofPassage,
  type ReviewSide,
} from "../proposal-change-location.js";
import { DiffBody } from "./DiffBody.js";
import { DiffReview } from "./DiffReview.js";
import { outcomeLabel } from "./agent-trace.js";
import { Preview } from "./Preview.js";
import "./proposal-review.css";
import { reviewChangeGroups, stageReviewChanges } from "../review-change-groups.js";
import type { ProposalRun } from "../proposal-review.js";
import type { PageAnchor } from "./preview-orientation.js";
import { compareLayoutAnchors } from "../layout-migration.js";
import { plural, statusCount, ui } from "../ui-locale.js";

type RenderState =
  | { status: "pending" }
  | {
      status: "done";
      result: RenderResult;
      proof: ReturnType<typeof indexProofText>;
    }
  | { status: "unavailable"; message: string };

function renderSummary(state: RenderState): string {
  if (state.status === "pending") return "Compiling locally…";
  if (state.status === "unavailable") return "Preview unavailable";
  const { result } = state;
  if (!result.ok || result.diagnostics.some((d) => d.severity === "error"))
    return "Compile failed";
  const pages = result.pageCount ?? result.pages.length;
  const warnings = result.diagnostics.filter(
    (d) => d.severity === "warning",
  ).length;
  return `${statusCount(pages, "page")} · ${warnings ? plural(warnings, "1 warning", "{n} warnings") : ui("No errors")}`;
}

function diagnosticPlace({ path, span }: Diagnostic): string {
  const line =
    span && ui("line {n}").replace("{n}", String(span.start.line));
  const place = [path, line].filter(Boolean).join(", ");
  return place && `${place}: `;
}

function hasPreview(state: RenderState): boolean {
  return (
    state.status === "done" &&
    state.result.ok &&
    !state.result.diagnostics.some((d) => d.severity === "error") &&
    state.result.pages.length > 0
  );
}

/** A hand-written candidate, and the document text it was written against. */
export interface ConflictResolution {
  text: string;
  source: string;
}

/**
 * An explicitly opened review of frozen project inputs. The caller keys this
 * component by snapshot generation and retains ownership of conflict-aware
 * Accept, refresh and all live state. This worker never uses server fallback.
 */
export function ProposalReview({
  currentInput,
  proposedInput,
  base,
  next,
  filePath,
  request,
  outcome,
  stale,
  conflict,
  onRefresh,
  onAccept,
  onReject,
  onRefine,
  onClose,
  onCandidateReview,
  requireCleanPreview = false,
  originalBase,
  resolution,
  onResolution,
}: {
  currentInput: ProjectInput | null;
  proposedInput: ProjectInput | null;
  base: string;
  next: string;
  filePath: string;
  request: string;
  outcome: string;
  stale: boolean;
  conflict: string | null;
  onRefresh: () => void;
  onAccept: () => void;
  onReject: () => void;
  onRefine: (instructions: string) => void;
  onClose: () => void;
  onCandidateReview?: (run: ProposalRun) => void;
  requireCleanPreview?: boolean;
  originalBase?: string;
  /** Text written for a conflict, kept by the owner across refresh and close. */
  resolution: ConflictResolution | null;
  onResolution: (resolution: ConflictResolution) => void;
}) {
  const workspaceRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [side, setSide] = useState<ReviewSide>(
    proposedInput ? "proposed" : "current",
  );
  const [viewOverride, setViewOverride] = useState<"preview" | "source" | null>(
    null,
  );
  const [current, setCurrent] = useState<RenderState>({ status: "pending" });
  const [proposed, setProposed] = useState<RenderState>({ status: "pending" });
  const [changeIndex, setChangeIndex] = useState(0);
  const [selectedChanges, setSelectedChanges] = useState<number[] | null>(null);
  const [compareLayout, setCompareLayout] = useState(false);
  const [linkedPages, setLinkedPages] = useState(true);
  const [linkedPosition, setLinkedPosition] = useState<PageAnchor | undefined>();
  const [migration, setMigration] = useState<PageAnchor | undefined>();
  useEffect(() => setMigration(undefined), [changeIndex, currentInput, proposedInput]);
  function visitMigration(version: ReviewSide, page: number) {
    setSide(version);
    setCompareLayout(false);
    setViewOverride("preview");
    setMigration({ page: page - 1, fraction: 0 });
  }
  const layout = useMemo(() => {
    if (!currentInput || !proposedInput || current.status !== "done" || proposed.status !== "done"
      || !hasPreview(current) || !hasPreview(proposed)) return;
    return compareLayoutAnchors(currentInput, proposedInput, current, proposed);
  }, [currentInput, proposedInput, current, proposed]);
  const changes = useMemo(() => reviewChangeGroups(base, next), [base, next]);
  const selectedIds = new Set(selectedChanges ?? changes.map(change => change.id));
  const currentSource = currentInput?.files.find(file => file.path === filePath)?.text ?? base;
  const original = originalBase ?? base;
  const resolved = resolution?.text ?? next;
  const reviewCandidate = (candidate: string) => {
    if (stale || !onCandidateReview || candidate === currentSource) return;
    onCandidateReview({ baseSource: currentSource, finalSource: candidate,
      blocks: [{ search: currentSource, replace: candidate }] });
  };

  useEffect(() => {
    headingRef.current?.focus();
    const workspace = workspaceRef.current;
    const viewport =
      typeof window === "undefined" ? null : window.visualViewport;
    if (!workspace || !viewport) return;
    const fitControls = () => {
      const inset =
        viewport.scale === 1
          ? Math.max(
              0,
              window.innerHeight - viewport.height - viewport.offsetTop,
            )
          : 0;
      workspace.style.setProperty("--review-keyboard-inset", `${inset}px`);
    };
    fitControls();
    viewport.addEventListener("resize", fitControls);
    viewport.addEventListener("scroll", fitControls);
    return () => {
      viewport.removeEventListener("resize", fitControls);
      viewport.removeEventListener("scroll", fitControls);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let compiler: Compiler | undefined;
    setCurrent(
      currentInput
        ? { status: "pending" }
        : {
            status: "unavailable",
            message: "The current project cannot be rendered.",
          },
    );
    setProposed(
      proposedInput
        ? { status: "pending" }
        : {
            status: "unavailable",
            message:
              "The proposal conflicts with the current project. Inspect the original source changes below.",
          },
    );
    // One dedicated worker for this generation; sequential jobs avoid competing
    // requests and neither successful render is borrowed from the live preview.
    if (currentInput || proposedInput) {
      void initCompiler("local")
        .then(async (local) => {
          compiler = local;
          if (disposed) {
            local.dispose();
            return;
          }
          const render = async (
            input: ProjectInput | null,
            setState: (state: RenderState) => void,
          ) => {
            if (!input || disposed) return;
            try {
              const result = await local.render(input);
              if (disposed) return;
              // The local renderer returns one SVG for the complete page stack.
              const svg = result.pages.length === 1 ? result.pages[0]!.svg : "";
              setState({
                status: "done",
                result,
                proof: indexProofText(parseSvgTextRuns(svg)),
              });
            } catch (error) {
              if (!disposed)
                setState({
                  status: "unavailable",
                  message:
                    error instanceof Error ? error.message : String(error),
                });
            }
          };
          await render(currentInput, setCurrent);
          await render(proposedInput, setProposed);
        })
        .catch((error: unknown) => {
          if (disposed) return;
          const message =
            error instanceof Error ? error.message : String(error);
          if (currentInput) setCurrent({ status: "unavailable", message });
          if (proposedInput) setProposed({ status: "unavailable", message });
        });
    }
    return () => {
      disposed = true;
      compiler?.dispose();
    };
  }, [currentInput, proposedInput]);

  const pending = current.status === "pending" || proposed.status === "pending";
  const blocked = stale || Boolean(conflict) || !proposedInput || (requireCleanPreview && !hasPreview(proposed));
  const sourceOnly = !pending && !hasPreview(proposed);
  const acceptReason = stale
    ? "Refresh this review before accepting."
    : conflict ||
      (!proposedInput
        ? "Resolve the proposal conflict before accepting."
        : pending
          ? "Preparing the frozen review previews…"
          : undefined);
  const selected = side === "current" ? current : proposed;
  const other = side === "current" ? proposed : current;
  const selectedInput = side === "current" ? currentInput : proposedInput;
  const passages = changes[Math.min(changeIndex, Math.max(0, changes.length - 1))] ?? firstChangePassages(base, next);
  const location = useMemo(() => {
    if (
      pending ||
      conflict ||
      !selectedInput ||
      selected.status !== "done" ||
      !hasPreview(selected)
    )
      return undefined;
    return locateProofPassage(
      passages[side],
      passages[side === "current" ? "proposed" : "current"],
      selected.proof,
      other.status === "done" && hasPreview(other) ? other.proof : undefined,
      selectedInput,
    );
  }, [pending, conflict, selectedInput, selected, other, passages, side]);
  // Both versions for the side-by-side view. Linked scrolling re-renders on every
  // scroll step, so neither the passage search nor the joined SVG may run there.
  const layouts = useMemo(() => compareLayout ? ([
    ["Current", current, proposed, currentInput], ["Proposed", proposed, current, proposedInput],
  ] as const).map(([label, state, other, input]) => {
    const version = label === "Current" ? "current" as const : "proposed" as const;
    return {
      label, version,
      svg: state.status === "done" && hasPreview(state) ? state.result.pages.map(page => page.svg).join("\n") : null,
      highlight: state.status === "done" && input && !pending ? locateProofPassage(
        passages[version], passages[version === "current" ? "proposed" : "current"], state.proof,
        other.status === "done" ? other.proof : undefined, input,
      ) : undefined,
    };
  }) : [], [compareLayout, current, proposed, currentInput, proposedInput, pending, passages]);
  const fallback = !pending && !location;
  const mobileView = viewOverride ?? (fallback ? "source" : "preview");
  const svg =
    selected.status === "done" && hasPreview(selected)
      ? selected.result.pages.map((page) => page.svg).join("\n") || null
      : null;

  return (
    <section
      ref={workspaceRef}
      className="proposal-review-workspace"
      data-testid="proposal-review-workspace"
      data-stale={stale}
      data-ready={!pending}
      aria-label="Proposal review"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        const field = (event.target as HTMLElement).tagName;
        // Escape also ends an input method's composition and closes an open list.
        if (event.nativeEvent.isComposing || field === "SELECT") return;
        event.preventDefault();
        if (field === "TEXTAREA") headingRef.current?.focus();
        else onClose();
      }}
    >
      <header className="proposal-review-heading">
        <div>
          <h2 ref={headingRef} tabIndex={-1}>
            Review changes
          </h2>
          <p title={request}>{request || "Agent proposal"}</p>
        </div>
        <button
          type="button"
          data-testid="proposal-review-close"
          onClick={onClose}
          aria-label="Close proposal review"
        >
          Close
        </button>
      </header>
      {(stale || conflict) && (
        <div className="proposal-review-warning" role="status">
          <span>
            {stale
              ? "The project changed after this review opened. Refresh to review the current inputs."
              : conflict}
          </span>
          <button
            type="button"
            data-testid="proposal-review-refresh"
            onClick={onRefresh}
          >
            Refresh review
          </button>
        </div>
      )}
      {conflict && <details className="proposal-conflict-resolution" open>
        <summary>Resolve this conflict with a new reviewed candidate</summary>
        <div className="proposal-conflict-changes">
          <section><h3>{ui("Changed meanwhile")}</h3><DiffBody base={original} next={currentSource} context={3} /></section>
          <section><h3>{ui("Agent change")}</h3><DiffBody base={original} next={next} context={3} /></section>
        </div>
        <details>
          <summary>{ui("Full texts")}</summary>
          <div className="proposal-conflict-versions">
            <section><h3>Original</h3><pre>{original}</pre></section>
            <section><h3>Current</h3><pre>{currentSource}</pre></section>
            <section><h3>Proposed</h3><pre>{next}</pre></section>
          </div>
        </details>
        {onCandidateReview && <><label>Resolved candidate<textarea value={resolved} rows={5} onChange={event => onResolution({ text: event.target.value, source: currentSource })} /></label>
          {resolution && resolution.source !== currentSource && <p>{ui("You wrote this text for an earlier version of the document. Check it against the current changes.")}</p>}
          <button type="button" disabled={stale || resolved === currentSource} onClick={() => reviewCandidate(resolved)}>Compile resolution for review</button>
          <p>Both versions stay intact until you inspect the new proof and explicitly accept it. Refresh first if the live project changed.</p></>}
      </details>}
      <DiffReview
        base={base}
        next={next}
        outcome={outcome}
        onAccept={onAccept}
        onReject={onReject}
        onRefine={onRefine}
        acceptDisabled={blocked || pending}
        {...(acceptReason ? { acceptDisabledReason: acceptReason } : {})}
        acceptLabel="Accept changes"
        actionNote={
          acceptReason ?? (requireCleanPreview && !hasPreview(proposed) ? "This staged candidate must compile cleanly before you can accept it." : undefined) ??
          (sourceOnly
            ? "Preview unavailable. Accept applies the source changes only; visual output is unverified."
            : "Accept applies these changes to your document.")
        }
        renderBody={(source) => (
          <div
            className="proposal-review-body"
            data-mobile-view={mobileView}
            data-source-first={fallback}
          >
            <div className="proposal-review-toolbar">
              {changes.length <= 1 ? (
                <span className="proposal-location">Line {passages[side].line}</span>
              ) : <div role="group" aria-label="Changed passage navigation" className="proposal-change-navigation">
                <button type="button" aria-label="Previous change" disabled={changeIndex <= 0} onClick={() => setChangeIndex(value => value - 1)}>←</button>
                <label>Change <select aria-label="Visit changed passage" value={changeIndex} onChange={event => setChangeIndex(Number(event.target.value))}>
                  {changes.map((change, index) => <option key={change.id} value={index}>{index + 1} of {changes.length} · line {change[side].line}</option>)}
                </select></label>
                <button type="button" aria-label="Next change" disabled={changeIndex >= changes.length - 1} onClick={() => setChangeIndex(value => value + 1)}>→</button>
              </div>}
              <div
                role="group"
                aria-label="Review version"
                className="proposal-review-switch"
              >
                {(["current", "proposed"] as const).map((version) => (
                  <button
                    type="button"
                    key={version}
                    data-testid={`proposal-review-${version}`}
                    aria-pressed={side === version}
                    onClick={() => {
                      setSide(version);
                      setMigration(undefined);
                      setViewOverride(null);
                    }}
                  >
                    {version === "current" ? "Current" : "Proposed"}
                  </button>
                ))}
              </div>
              <span className="proposal-review-compile" role="status">
                {location
                  ? `${passages[side].lines.length ? "Change" : "Adjacent passage"} on page ${location.page + 1}`
                  : renderSummary(selected)}
              </span>
              <button
                type="button"
                className="proposal-review-source-toggle"
                data-testid="proposal-review-source"
                aria-pressed={mobileView === "source"}
                onClick={() =>
                  setViewOverride(
                    mobileView === "source" ? "preview" : "source",
                  )
                }
              >
                {mobileView === "source" ? "Preview" : "Source diff"}
              </button>
              <button type="button" className="proposal-layout-toggle" aria-pressed={compareLayout} onClick={() => setCompareLayout(value => !value)}>Side by side</button>
              {compareLayout && <label className="proposal-layout-toggle"><input type="checkbox" checked={linkedPages} onChange={event => setLinkedPages(event.target.checked)} />Link page positions</label>}
            </div>
            <div
              className="proposal-review-canvas"
              aria-label={`${side === "current" ? "Current" : "Proposed"} rendered document`}
            >
              {location && passages[side].lines.length > 0 && (
                <div className="proposal-excerpt" tabIndex={0} aria-label="Changed source excerpt">
                  <strong>{side === "current" ? "Current" : "Proposed"} · line {passages[side].line}</strong>
                  <pre>{passages[side].lines.join("\n").trim()}</pre>
                </div>
              )}
              {compareLayout ? <div className="proposal-layout-comparison" data-selected={side}>
                {layouts.map(({ label, version, svg, highlight }) => {
                  return <section key={label} data-version={version} aria-label={`${label} layout`}>
                  <h3>{label}</h3><Preview svg={svg}
                    placeholder={`${label} preview unavailable`}
                    windowPages
                    {...(highlight ? { proofHighlight: highlight.rect } : {})}
                    {...(linkedPages && linkedPosition ? { readingPosition: linkedPosition } : {})}
                    onReadingPosition={position => {
                      if (linkedPages) setLinkedPosition(previous => previous?.page === position.page && Math.abs(previous.fraction - position.fraction) < 0.002 ? previous : position);
                    }} /></section>;
                })}
              </div> : <Preview
                key={side + mobileView}
                testId="proposal-review-preview"
                svg={svg}
                {...(migration ? { readingPosition: migration } : location ? { proofHighlight: location.rect } : {})}
                placeholder={
                  selected.status === "pending"
                    ? "Compiling this snapshot locally…"
                    : "No rendered preview. Inspect the source changes."
                }
              />}
            </div>
            <aside
              className="proposal-review-inspector"
              aria-label="Proposal source and diagnostics"
            >
              {layout && <details className="proposal-layout-migration">
                <summary>Layout · {layout.moved.length} moved · {layout.unresolved.length} unresolved · {layout.overflow.length} new overflow notices</summary>
                <p>Compared unique headings and labeled captions. Page count change {layout.extraPages > 0 ? "+" : ""}{layout.extraPages}.</p>
                {layout.limited && <p>Only the first 300 anchors in each proof were checked.</p>}
                {layout.moved.map(({ key, from, to }) => <p key={key}>{key}{" "}
                  <button type="button" onClick={() => visitMigration("current", from)}>Current page {from}</button>{" → "}
                  <button type="button" onClick={() => visitMigration("proposed", to)}>Proposed page {to}</button>
                </p>)}
                {layout.overflow.map((message, index) => <p key={index}>{message}</p>)}
                {layout.unresolved.length > 0 && <p>New, removed or ambiguous anchors · {layout.unresolved.join(", ")}</p>}
              </details>}
              <h3>Source changes</h3>
              {onCandidateReview && !conflict && changes.length > 1 && <details className="proposal-stage-changes">
                <summary>Choose independent edits to review ({selectedIds.size}/{changes.length})</summary>
                <p>Stage complete changes, then compile a new candidate. Dependent changes may fail compilation; no edit is applied here.</p>
                {changes.map((change, index) => <label key={change.id}><input type="checkbox" checked={selectedIds.has(change.id)} onChange={event => {
                  const chosen = new Set(selectedIds); if (event.target.checked) chosen.add(change.id); else chosen.delete(change.id);
                  setSelectedChanges([...chosen]);
                }} />Change {index + 1} · line {change.current.line}</label>)}
                <button type="button" disabled={stale || selectedIds.size === 0 || selectedIds.size === changes.length}
                  onClick={() => reviewCandidate(stageReviewChanges(base, next, selectedIds))}>Compile selected changes for review</button>
              </details>}
              <p className="proposal-review-file" title={filePath}>
                {filePath} · line {passages[side].line}
              </p>
              {fallback && (
                <p className="proposal-review-diagnostic">
                  {passages[side].lines.length
                    ? "This change could not be located in the rendered page."
                    : "The changed passage is absent from this version."}
                </p>
              )}
              {(
                [
                  ["Current", current],
                  ["Proposed", proposed],
                ] as const
              ).map(([label, state]) =>
                state.status === "unavailable" ? (
                  <p key={label} className="proposal-review-diagnostic">
                    {label}: {state.message}
                  </p>
                ) : state.status === "done" &&
                  state.result.diagnostics.length > 0 ? (
                  <details
                    key={label}
                    className="proposal-review-diagnostics"
                    open
                  >
                    <summary>
                      {label} diagnostics ({state.result.diagnostics.length})
                    </summary>
                    <ul>
                      {state.result.diagnostics.map((diagnostic, index) => (
                        <li key={index}>
                          {diagnostic.severity}:{" "}
                          {diagnosticPlace(diagnostic)}
                          {diagnostic.message}
                          {diagnostic.hints?.[0] && (
                            <div className="diag-hint">
                              {ui("Hint")} · {diagnostic.hints[0]}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null,
              )}
              {source}
              <details className="proposal-review-run-details">
                <summary>Run details</summary>
                <p>Outcome: {outcomeLabel(outcome)}</p>
                <p>Current: {renderSummary(current)}</p>
                <p>Proposed: {renderSummary(proposed)}</p>
                <p>Compiled on this device</p>
              </details>
            </aside>
          </div>
        )}
      />
    </section>
  );
}
