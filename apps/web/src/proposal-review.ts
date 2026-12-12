import type { EditBlock, ProjectInput } from "@galley/shared";
import { resolveAccept } from "@galley/agent-apply";

export interface ProposalRun {
  runId?: string;
  baseSource: string;
  finalSource: string;
  blocks: EditBlock[];
  editBatches?: EditBlock[][];
}

export interface ProposalProject {
  fileId: string;
  path: string;
  input: ProjectInput;
  /** Includes the compile input and the identities of unresolved assets. */
  key: string;
}

export interface ProposalReviewPlan {
  project: ProposalProject | null;
  proposedInput: ProjectInput | null;
  base: string;
  next: string;
  conflict: string | null;
}

export function planProposalReview(
  project: ProposalProject | null,
  run: ProposalRun,
): ProposalReviewPlan {
  const unavailable = {
    project,
    proposedInput: null,
    base: run.baseSource,
    next: run.finalSource,
  };
  const file = project?.input.files.find((file) => file.path === project.path);
  if (!project || !file) {
    return {
      ...unavailable,
      conflict:
        "Could not apply these changes. The project or target file is unavailable.",
    };
  }
  const resolved = resolveAccept(
    file.text,
    run.baseSource,
    run.finalSource,
    run.blocks,
    run.editBatches,
  );
  if (!resolved.applied || resolved.source === undefined) {
    return {
      ...unavailable,
      conflict:
        "Could not apply these changes. The file changed and the proposed edits no longer match.",
    };
  }
  const next = resolved.source;
  return {
    project,
    proposedInput: {
      ...project.input,
      files: project.input.files.map((entry) =>
        entry === file ? { ...entry, text: next } : entry,
      ),
    },
    base: file.text,
    next,
    conflict: null,
  };
}

export function sameProposalProject(
  a: ProposalProject | null,
  b: ProposalProject | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.fileId === b.fileId && a.path === b.path && a.key === b.key;
}

/** Validate the exact comparison at action time, including the conflict-aware edit. */
export function reviewedProposalSource(
  plan: ProposalReviewPlan,
  latest: ProposalProject | null,
  run: ProposalRun,
): string | null {
  if (
    !plan.proposedInput ||
    !latest ||
    !sameProposalProject(plan.project, latest)
  )
    return null;
  const current = latest.input.files.find((file) => file.path === latest.path);
  if (!current) return null;
  const resolved = resolveAccept(
    current.text,
    run.baseSource,
    run.finalSource,
    run.blocks,
    run.editBatches,
  );
  return resolved.applied && resolved.source === plan.next
    ? resolved.source
    : null;
}
