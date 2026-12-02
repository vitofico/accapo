import { useEffect, useMemo, useRef, useState } from "react";
import { parseSvgTextRuns, type Compiler } from "@galley/compiler";
import type { ProjectInput, RenderResult } from "@galley/shared";
import { initCompiler } from "../compiler-assets.js";
import {
  firstChangePassages,
  indexProofText,
  locateProofPassage,
  type ReviewSide,
} from "../proposal-change-location.js";
import { DiffReview } from "./DiffReview.js";
import { Preview } from "./Preview.js";
import "./proposal-review.css";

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
  return `${pages} ${pages === 1 ? "page" : "pages"} · ${warnings ? `${warnings} warnings` : "No errors"}`;
}

function hasPreview(state: RenderState): boolean {
  return (
    state.status === "done" &&
    state.result.ok &&
    !state.result.diagnostics.some((d) => d.severity === "error") &&
    state.result.pages.length > 0
  );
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
  const blocked = stale || Boolean(conflict) || !proposedInput;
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
  const passages = useMemo(() => firstChangePassages(base, next), [base, next]);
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
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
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
          acceptReason ??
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
            </div>
            <div
              className="proposal-review-canvas"
              aria-label={`${side === "current" ? "Current" : "Proposed"} rendered document`}
            >
              <Preview
                key={side + mobileView}
                testId="proposal-review-preview"
                svg={svg}
                {...(location ? { proofHighlight: location.rect } : {})}
                placeholder={
                  selected.status === "pending"
                    ? "Compiling this snapshot locally…"
                    : "No rendered preview. Inspect the source changes."
                }
              />
            </div>
            <aside
              className="proposal-review-inspector"
              aria-label="Proposal source and diagnostics"
            >
              <h3>Source changes</h3>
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
                          {diagnostic.path ? `${diagnostic.path}: ` : ""}
                          {diagnostic.message}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null,
              )}
              {source}
              <details className="proposal-review-run-details">
                <summary>Run details</summary>
                <p>Outcome: {outcome}</p>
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
