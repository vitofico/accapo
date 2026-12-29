import { useRef, useState, type ReactNode } from "react";
import { meaningChanges } from "../meaning-changes.js";
import { plural } from "../ui-locale.js";
import { DiffBody } from "./DiffBody.js";
import { outcomeLabel } from "./agent-trace.js";

/**
 * The diff review UI (docs/editing-and-diff.md): a unified line diff from base →
 * final scratch, with Accept / Reject. The diff is a *view*; Accept re-applies
 * the edit blocks conflict-aware (handled by the caller), it does not apply this
 * textual diff.
 *
 * 11.8c — refine the pending proposal: when `onRefine` is provided, a "Refine…"
 * affordance appears next to Accept/Reject. It reveals an inline instruction
 * field; submitting hands the instruction to the caller, which starts a NEW run
 * from the PENDING proposal (this proposal's final source becomes the new base),
 * replacing this DiffReview when the chained run completes. The Accept semantics
 * are unchanged — `onRefine` is purely additive. Deterministic meaning-change
 * cues accompany every proposal independently of refinement.
 */
export function DiffReview({
  base,
  next,
  outcome,
  onAccept,
  onReject,
  onRefine,
  renderBody,
  actionNote,
  acceptDisabled = false,
  acceptDisabledReason,
  acceptLabel = "Accept",
}: {
  base: string;
  next: string;
  outcome: string;
  onAccept: () => void;
  onReject: () => void;
  /**
   * Optional (11.8c): iterate on this pending proposal. Receives the trimmed,
   * non-empty refine instruction; the caller starts a chained run. Returning
   * false means no run started, so the typed instruction stays. Absent → no
   * Refine affordance.
   */
  onRefine?: (instruction: string) => boolean | void;
  /** Dedicated review can arrange the shared source view beside its preview. */
  renderBody?: (body: ReactNode) => ReactNode;
  actionNote?: ReactNode;
  acceptDisabled?: boolean;
  acceptDisabledReason?: string;
  acceptLabel?: string;
}) {
  const refineButtonRef = useRef<HTMLButtonElement>(null);
  const [refining, setRefining] = useState(false);
  const [instruction, setInstruction] = useState("");
  const trimmed = instruction.trim();
  const changes = meaningChanges(base, next);

  const submitRefine = () => {
    if (!onRefine || trimmed === "") return;
    if (onRefine(trimmed) === false) return;
    // The chained run resets the agent state and unmounts this DiffReview when it
    // completes; reset our local affordance so a re-mount starts clean.
    setRefining(false);
    setInstruction("");
  };

  const acceptButton = (
    <button
      onClick={onAccept}
      data-testid="accept"
      disabled={acceptDisabled}
      title={acceptDisabledReason ?? "Apply these changes to the document"}
    >
      {acceptLabel}
    </button>
  );

  const sourceBody = (
    <>
      {(changes.length > 0 || !renderBody) && <details data-testid="meaning-changes">
        <summary>
          {plural(changes.length, "Meaning changes to check (1 category)", "Meaning changes to check ({n} categories)")}
        </summary>
        <p>
          Deterministic token changes only; verify context in the diff. This
          does not validate facts or catch every consequential edit.
        </p>
        {changes.map((change) => (
          <div key={change.kind}>
            <strong>{change.kind}</strong>
            <p>Removed: {change.removed.join(", ") || "None"}</p>
            <p>Added: {change.added.join(", ") || "None"}</p>
          </div>
        ))}
      </details>}
      <DiffBody base={base} next={next} {...(renderBody ? { context: 3 } : {})} />
    </>
  );

  return (
    <div
      className="diff-review"
      data-testid="diff-review"
      data-outcome={outcome}
    >
      {renderBody?.(sourceBody)}
      <div className="diff-head">
        <span>{actionNote ?? `Proposed changes (${outcomeLabel(outcome)})`}</span>
        <span className="diff-actions">
          {/* B13(8): Accept applies immediately (single-click contract kept — the
              edit is reversible via version history), but the title spells out
              that it writes the changes to the document so it isn't a surprise. */}
          {!renderBody && acceptButton}
          <button
            onClick={onReject}
            data-testid="reject"
            title="Discard this proposal"
          >
            Reject
          </button>
          {onRefine && (
            <button
              type="button"
              ref={refineButtonRef}
              data-testid="refine-proposal"
              aria-expanded={refining}
              onClick={() => setRefining((r) => !r)}
              // B13(9): make the Refine affordance self-describing on hover/focus.
              title="Refine this proposal with a follow-up request before accepting"
            >
              Refine…
            </button>
          )}
          {renderBody && acceptButton}
        </span>
      </div>
      {/* B13(9): a one-line discovery hint for the iterate-then-accept loop. Only
          rendered when refining is available, so the shipped (no-onRefine)
          DiffReview is byte-for-byte unchanged. */}
      {onRefine && !renderBody && (
        <p className="diff-refine-hint" data-testid="refine-hint">
          Keep refining until the proposal is right, then Accept once.
        </p>
      )}
      {onRefine && refining && (
        <form
          className="diff-refine"
          data-testid="refine-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitRefine();
          }}
        >
          <input
            type="text"
            className="diff-refine-input"
            data-testid="refine-input"
            value={instruction}
            autoFocus
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setRefining(false);
                setInstruction("");
                refineButtonRef.current?.focus();
              }
            }}
            placeholder="Refine this proposal… (e.g. make it shorter)"
            aria-label="Refine instruction"
            spellCheck={false}
          />
          <button
            type="submit"
            data-testid="refine-submit"
            disabled={trimmed === ""}
          >
            Refine
          </button>
        </form>
      )}
      {!renderBody && sourceBody}
    </div>
  );
}
