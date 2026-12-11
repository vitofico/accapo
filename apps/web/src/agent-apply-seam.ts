/** Browser/headless adapters share the actual proposal mutation and live rechecks. */
import type { BlobStore, CollabProject } from "@galley/collab";
import { acceptFileProposal, acceptSingleProposal, type FrozenApply, type ProposalMutationOutcome } from "@galley/agent-apply";

export function makeHeadlessApplySeam(project: CollabProject, blobStore: BlobStore | null, canMutate = true): (frozen: FrozenApply) => Promise<boolean> {
  const deps = { project, blobStore, canMutate: () => canMutate };
  return async frozen => (frozen.kind === "single"
    ? acceptSingleProposal(frozen.record, deps)
    : await acceptFileProposal(frozen.record, deps)).applied;
}

/** Presentation stays in the foreground; the package returns structured reasons. */
export function proposalMutationMessage(outcome: Exclude<ProposalMutationOutcome, { applied: true }>): string {
  switch (outcome.reason) {
    case "forbidden": return "You no longer have permission to apply this proposal.";
    case "target": return `Could not apply the proposal — ${outcome.detail ?? "target unavailable"}`;
    case "conflict": return `Could not apply cleanly — the project changed since the proposal. ${outcome.detail ?? "Ask the agent to re-propose."}`;
    case "blob_store": return "Could not apply the proposal — the binary store is unavailable, so its image bytes cannot be verified.";
    case "missing_blob": return `Could not apply the proposal — the bytes for ${outcome.detail ?? "an asset"} have not arrived yet. Nothing was applied; try Accept again once the upload finishes.`;
    case "resolved": return "This proposal was already reviewed. Nothing was applied.";
    case "error": return `Could not finish applying the proposal — ${outcome.detail ?? "unexpected failure"}`;
  }
}
