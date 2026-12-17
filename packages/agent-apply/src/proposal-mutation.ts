/** Shared mutation chokepoint. Callers own consent, serialization and presentation. */
import type { Author } from "@galley/shared";
import {
  getProposal,
  getFileProposal,
  resolveProposal,
  resolveFileProposal,
  type BlobStore,
  type CollabProject,
  type FileProposalRecord,
  type ProposalRecord,
} from "@galley/collab";
import { findProposalTarget } from "./find-proposal-target.js";
import { resolveAccept } from "./accept.js";
import {
  applyAcceptedFileAsAgent,
  applyAcceptedFileSetAsAgent,
} from "./apply-accepted-files.js";
import {
  planMailboxFileProposalAccept,
  verifyBinaryBlobsPresent,
} from "./file-proposal-accept.js";

export type ProposalMutationOutcome =
  | { applied: true }
  | {
      applied: false;
      reason:
        | "forbidden"
        | "target"
        | "conflict"
        | "blob_store"
        | "missing_blob"
        | "resolved"
        | "error";
      detail?: string;
    };
export interface ProposalMutationDeps {
  project: CollabProject;
  blobStore: BlobStore | null;
  canMutate(): boolean;
  /** Verdict author represents manual or standing human consent. */
  author?: Author;
  runId?: string;
}
const HUMAN: Author = { kind: "human", userId: "me" };

export function acceptSingleProposal(
  record: ProposalRecord,
  deps: ProposalMutationDeps,
): ProposalMutationOutcome {
  if (!deps.canMutate()) return { applied: false, reason: "forbidden" };
  if (getProposal(deps.project, record.id)?.status !== "pending")
    return { applied: false, reason: "resolved" };
  const target = findProposalTarget(
    deps.project.snapshot().files,
    record.filePath,
  );
  if (!target.ok)
    return {
      applied: false,
      reason: "target",
      detail:
        target.reason === "missing"
          ? `${record.filePath} is no longer in the project.`
          : `${target.count} files share ${record.filePath}. Resolve duplicate paths first.`,
    };
  const resolved = resolveAccept(
    target.file.text,
    record.baseText,
    record.proposedText,
    record.blocks,
  );
  if (!resolved.applied)
    return {
      applied: false,
      reason: "conflict",
      detail: `${resolved.conflicts} block(s) no longer match.`,
    };
  try {
    applyAcceptedFileAsAgent(
      deps.project,
      target.file.fileId,
      resolved.source!,
      deps.runId ?? "mcp",
    );
    resolveProposal(deps.project, record.id, "accepted", deps.author ?? HUMAN);
    return { applied: true };
  } catch (error) {
    return { applied: false, reason: "error", detail: String(error) };
  }
}

export async function acceptFileProposal(
  record: FileProposalRecord,
  deps: ProposalMutationDeps,
): Promise<ProposalMutationOutcome> {
  if (!deps.canMutate()) return { applied: false, reason: "forbidden" };
  const probe = planMailboxFileProposalAccept(deps.project.snapshot(), record.ops);
  if (!probe.ok)
    return { applied: false, reason: "conflict", detail: probe.reason };
  if (probe.plan.binaryCreates.length) {
    if (!deps.blobStore) return { applied: false, reason: "blob_store" };
    const present = await verifyBinaryBlobsPresent(
      probe.plan.binaryCreates,
      deps.blobStore,
    );
    if (!present.ok)
      return {
        applied: false,
        reason: "missing_blob",
        detail: present.missingPath,
      };
  }
  // Re-read permissions, verdict and project after every async byte check.
  if (!deps.canMutate()) return { applied: false, reason: "forbidden" };
  if (getFileProposal(deps.project, record.id)?.status !== "pending")
    return { applied: false, reason: "resolved" };
  const planned = planMailboxFileProposalAccept(deps.project.snapshot(), record.ops);
  if (!planned.ok)
    return { applied: false, reason: "conflict", detail: planned.reason };
  try {
    applyAcceptedFileSetAsAgent(
      deps.project,
      planned.plan,
      deps.runId ?? "mcp",
    );
    resolveFileProposal(
      deps.project,
      record.id,
      "accepted",
      deps.author ?? HUMAN,
    );
    for (const binary of planned.plan.binaryCreates)
      await deps.blobStore
        ?.markServable(binary.asset.hash)
        .catch(() => undefined);
    return { applied: true };
  } catch (error) {
    return { applied: false, reason: "error", detail: String(error) };
  }
}
