import { MailboxCompileCheck } from "./MailboxCompileCheck.js";
import type { MailboxReviewResult } from "../mailbox-review.js";
import { useState } from "react";
import { reviewWindow, RECORDS_PER_RUN_MAX } from "@galley/collab";
import { ReviewWindow } from "./ReviewWindow.js";
import type { ProposalRecord, FileProposalRecord, RunGroup } from "@galley/collab";
import { isGroupVerified } from "../run-accept-all.js";
import { McpProposals, MAX_RENDERED_PROPOSALS } from "./McpProposals.js";
import { McpFileProposals } from "./McpFileProposals.js";

/**
 * RunReviewCard (ADR-0025 §5, Task 5) — ONE card per agent run.
 *
 * An external (MCP) agent run publishes several proposals; instead of one Accept
 * card per record, this collapses a run's pending records into a single card with
 * one **Accept-all** / **Reject-all** decision, and an expandable per-record
 * detail that reuses the EXISTING {@link McpProposals} / {@link McpFileProposals}
 * diff bodies (and their per-record Accept/Reject — still individually reviewable).
 *
 * A SINGLE-record run (the common case — one edit, or a legacy/un-grouped record)
 * is rendered as the FAMILIAR per-record card INLINE (the existing
 * {@link McpProposals} / {@link McpFileProposals} body, native testids and
 * per-record Accept/Reject) with no run ceremony — no expand, no Accept-all. The
 * grouped Accept-all UI below is reserved for runs that bundle MORE than one
 * change.
 *
 * Provenance is never hidden behind a bulk action (§5):
 *  - the header shows whether the run is provenance-VERIFIED (every record signed)
 *    or UNVERIFIED (a mixed/unsigned group) — a VISIBLE chip either way;
 *  - **Accept-all requires a complete, closed run**
 *    (`group.streaming` — "run in progress…"), since accepting mid-stream would
 *    race records the agent hasn't finished emitting. It is NOT gated on
 *    provenance: Accept-all merely sequences the SAME conflict-aware per-record
 *    gate (each record re-validated against the live snapshot), so an unsigned run
 *    applies through the identical path, signed or not.
 *
 * `runId` is non-authoritative — grouping only. The per-record handlers are the
 * same conflict-aware gate ProjectApp already uses; Accept-all just sequences them
 * (via the `run-accept-all` helper, in the caller) and never bypasses a check.
 */
export function RunReviewCard({
  group,
  recordPage = 0,
  onRecordPage,
  onAcceptAll,
  onRejectAll,
  onAcceptRecord,
  onRejectRecord,
  onError,
  onCheck,
  checkRevision,
}: {
  group: RunGroup;
  recordPage?: number;
  onRecordPage?: (page: number) => void;
  onCheck?: () => Promise<MailboxReviewResult>;
  checkRevision?: unknown;
  /** Accept the run's records in seq order, stopping on the first conflict (caller). */
  onAcceptAll: () => void | Promise<void>;
  /** Reject every CURRENTLY-received record of the run (received-only while streaming). */
  onRejectAll: () => void;
  /** Per-record Accept (the existing conflict-aware gate); returns success (sync or async). */
  onAcceptRecord: (
    record: ProposalRecord | FileProposalRecord,
  ) => void | boolean | Promise<boolean>;
  /** Per-record Reject (records the verdict in the mailbox). */
  onRejectRecord: (record: ProposalRecord | FileProposalRecord) => void;
  /** Surface an unexpected async-accept rejection through the parent's error notice. */
  onError?: (message: string) => void;
}): JSX.Element {
  const [detailPage, setDetailPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  // B2: Accept-all is async (it awaits each per-record accept, including the blob
  // gate). Track its in-flight state so the button is disabled while a batch runs —
  // a second click can't double-fire it, and the promise is AWAITED inside
  // try/catch/finally so a rejection is surfaced (never swallowed) and the button
  // re-enables on BOTH success and failure.
  const [acceptingAll, setAcceptingAll] = useState(false);
  const runAcceptAll = async (): Promise<void> => {
    if (acceptingAll || group.streaming || group.overflow) return;
    setAcceptingAll(true);
    try {
      await onAcceptAll();
    } catch (err) {
      onError?.(`Could not apply the run — ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAcceptingAll(false);
    }
  };

  const records = group.records;
  const count = records.length + group.overflow;
  const window = reviewWindow(count, RECORDS_PER_RUN_MAX, recordPage);
  const request = records[0]?.request ?? "Agent run";
  const verified = !group.overflow && isGroupVerified(records);
  const size = MAX_RENDERED_PROPOSALS;
  const page = Math.min(detailPage, Math.max(0, Math.ceil(records.length / size) - 1));
  const start = page * size;
  const visible = records.slice(start, start + size);
  const details = visible.map(record =>
    "ops" in record
      ? <McpFileProposals key={record.id} proposals={[record]}
          onAccept={onAcceptRecord} onReject={onRejectRecord} {...(onError ? { onError } : {})} />
      : <McpProposals key={record.id} proposals={[record]}
          onAccept={onAcceptRecord} onReject={onRejectRecord} />
  );

  // A SINGLE-record run (the common case: one edit, a legacy/un-grouped record)
  // needs no run ceremony — render the FAMILIAR per-record card inline, with its
  // native testids (`mcp-proposal`/`accept`/`reject`, `mcp-file-proposal`/…) and
  // its own Accept/Reject. No expand, no separate Accept-all: a single change is
  // reviewed exactly as before. The grouped Accept-all UI is reserved for a run
  // that genuinely bundles MORE than one change (length > 1).
  if (count === 1) {
    return (
      <article
        className="run-review-card run-review-card--single"
        data-testid="run-review-card"
        data-run-id={group.runId}
        data-streaming={group.streaming ? "true" : "false"}
        data-verified={verified ? "true" : "false"}
      >
        {!group.overflow && onCheck && <MailboxCompileCheck check={onCheck} revision={checkRevision} records={records} />}
        {details}
      </article>
    );
  }

  // Accept-all is a bulk action, but it NEVER bypasses a real check: it just
  // sequences the SAME conflict-aware per-record gate (each record is re-validated
  // against the live snapshot on apply). Bulk decisions require a complete window and must wait for a run
  // that is still STREAMING — accepting mid-stream would race records the agent hasn't
  // finished emitting. Provenance stays a VISIBLE signal (the ✓ signed / ⚠
  // unverified chip below) but does not gate the bulk action: an unsigned run is
  // applied through the identical per-record gate, signed or not.
  const acceptAllDisabled = group.streaming || acceptingAll || group.overflow > 0;

  return (
    <article
      className="run-review-card"
      data-testid="run-review-card"
      data-run-id={group.runId}
      data-streaming={group.streaming ? "true" : "false"}
      data-verified={verified ? "true" : "false"}
    >
      {!group.overflow && onCheck && <MailboxCompileCheck check={onCheck} revision={checkRevision} records={records} />}
      <div className="run-review-head">
        <div className="run-review-title">
          <strong data-testid="run-review-request">{request}</strong>
          <span className="run-review-count" data-testid="run-review-count">
            {count} change{count === 1 ? "" : "s"}
          </span>
          <span
            className={
              verified
                ? "run-review-prov run-review-prov--verified"
                : "run-review-prov run-review-prov--unverified"
            }
            data-testid="run-review-provenance"
            data-verified={verified ? "true" : "false"}
            title={
              verified
                ? "Every change in this run is signed by the paired agent"
                : "This run mixes signed and unsigned changes — review each before accepting"
            }
          >
            {verified ? "✓ signed" : "⚠ unverified"}
          </span>
          {group.streaming && (
            <span className="run-review-streaming" data-testid="run-review-streaming" role="status">
              run in progress…
            </span>
          )}
        </div>
        <div className="run-review-actions diff-actions">
          <button
            type="button"
            data-testid="run-accept-all"
            disabled={acceptAllDisabled}
            title={
              group.overflow ? "Review large runs individually" : acceptAllDisabled
                ? "Accept all is unavailable (run in progress…)"
                : "Apply every change in this run, in order"
            }
            onClick={() => void runAcceptAll()}
          >
            {acceptingAll ? "Applying…" : "Accept all"}
          </button>
          <button
            type="button"
            data-testid="run-reject-all"
            disabled={acceptingAll || group.overflow > 0}
            title={group.overflow ? "Review large runs individually" : "Discard every change currently received for this run"}
            onClick={onRejectAll}
          >
            Reject all
          </button>
          <button
            type="button"
            data-testid="run-review-expand"
            aria-expanded={expanded}
            onClick={() => setExpanded((e) => !e)}
            title="Show each change in this run"
          >
            {expanded ? "Hide changes ▾" : "Show changes ▸"}
          </button>
        </div>
      </div>
      {group.overflow > 0 ? (
        <p role="status">Review this large run individually. Whole-run actions and checks are available when {RECORDS_PER_RUN_MAX} or fewer changes remain.</p>
      ) : group.streaming ? (
        <p className="run-review-note" data-testid="run-review-note">
          The agent is still proposing changes — accept individual changes below,
          or wait for the run to finish.
        </p>
      ) : (
        !verified && (
          <p className="run-review-note" data-testid="run-review-note">
            This run isn’t fully signed — expand to review each change, or Accept
            all to apply them through the same per-change review gate.
          </p>
        )
      )}
      {expanded && (
        <div className="run-review-detail" data-testid="run-review-detail">
          {onRecordPage && <ReviewWindow label="batches" window={window} total={count}
            onPage={value => { setDetailPage(0); onRecordPage(value); }} />}
          {records.length > size && (
            <nav className="diff-actions" aria-label="Changes in this run">
              <button type="button" disabled={page === 0} onClick={() => setDetailPage(page - 1)}>Previous changes</button>
              <span role="status">{window.start + start + 1}–{window.start + start + visible.length} of {count}</span>
              <button type="button" disabled={start + size >= records.length} onClick={() => setDetailPage(page + 1)}>Next changes</button>
            </nav>
          )}
          {details}
        </div>
      )}
    </article>
  );
}
