import { orderRunRecords } from "@galley/collab";
import {
  CollabProject,
  sha256Hex,
  type FileProposalRecord,
  type ProposalRecord,
} from "@galley/collab";
import {
  applyAcceptedFileAsAgent,
  applyAcceptedFileSetAsAgent,
  findProposalTarget,
  planMailboxFileProposalAccept,
  resolveAccept,
} from "@galley/agent-apply";
import type { CheckResult, ProjectInput } from "@galley/shared";
export type MailboxReviewResult =
  | { status: "checked"; check: CheckResult }
  | { status: "unchecked"; reason: string };
/** The compiler receives a scratch clone only. No handle to the live project crosses this boundary. */
export async function checkMailboxReview(
  state: Uint8Array,
  records: readonly (ProposalRecord | FileProposalRecord)[],
  getBlob: (hash: string) => Promise<Uint8Array | undefined>,
  check: (input: ProjectInput) => Promise<CheckResult>,
): Promise<MailboxReviewResult> {
  const scratch = new CollabProject();
  try {
    scratch.applyUpdate(state);
    for (const record of orderRunRecords(records)) {
      if (record.status !== "pending")
        return {
          status: "unchecked",
          reason: "This proposal is no longer pending. Refresh the review.",
        };
      if ("ops" in record) {
        const plan = planMailboxFileProposalAccept(scratch.snapshot(), record.ops);
        if (!plan.ok) return { status: "unchecked", reason: plan.reason };
        applyAcceptedFileSetAsAgent(scratch, plan.plan, "review-scratch");
      } else {
        const target = findProposalTarget(
          scratch.snapshot().files,
          record.filePath,
        );
        if (!target.ok)
          return {
            status: "unchecked",
            reason: "The proposed file is missing or ambiguous.",
          };
        const resolved = resolveAccept(
          target.file.text,
          record.baseText,
          record.proposedText,
          record.blocks,
        );
        if (!resolved.applied || resolved.source === undefined)
          return {
            status: "unchecked",
            reason: "The proposed edits conflict with the current text.",
          };
        applyAcceptedFileAsAgent(
          scratch,
          target.file.fileId,
          resolved.source,
          "review-scratch",
        );
      }
    }
    const input = scratch.toProjectInput();
    if (!input)
      return {
        status: "unchecked",
        reason: "The proposed project has no compile entrypoint.",
      };
    const binaryFiles: NonNullable<ProjectInput["binaryFiles"]> = [];
    for (const file of scratch.snapshot().binaryFiles ?? []) {
      if (file.deleted) continue;
      const bytes = await getBlob(file.hash);
      if (
        !bytes ||
        bytes.byteLength !== file.size ||
        (await sha256Hex(bytes)) !== file.hash
      )
        return {
          status: "unchecked",
          reason: `Asset unavailable for review: ${file.path}`,
        };
      binaryFiles.push({ path: file.path, bytes });
    }
    return {
      status: "checked",
      check: await check({
        ...input,
        ...(binaryFiles.length ? { binaryFiles } : {}),
      }),
    };
  } catch {
    return {
      status: "unchecked",
      reason:
        "The scratch compiler is unavailable. The live document was not changed.",
    };
  } finally {
    scratch.destroy();
  }
}
