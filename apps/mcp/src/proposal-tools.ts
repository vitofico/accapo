import { z } from "zod";
import {
  FILE_PROPOSAL_LIMITS,
  fileProposalSizeViolation,
  proposalSizeViolation,
  type FileProposalOp,
} from "@galley/collab";
import { TEXT_OP_SCHEMAS } from "./propose-build.js";
import { previewIdParam, verifyPreview } from "./scratch-tools.js";
import { READ_LIMITS, type ToolSurface } from "./surface.js";

export const textOperation = z.discriminatedUnion("kind", [...TEXT_OP_SCHEMAS]);
export const localOperation = z.discriminatedUnion("kind", [
  ...TEXT_OP_SCHEMAS,
  z.object({
    kind: z.literal("create-binary"),
    path: z
      .string()
      .min(1)
      .max(READ_LIMITS.maxPathChars)
      .describe(
        "Canonical path of the NEW binary file, e.g. /figures/logo.png.",
      ),
    bytes: z
      .string()
      .min(1)
      // base64 expands ~4/3; bound the encoded string so the DECODED
      // bytes can never exceed the blob cap (re-checked exactly after decode).
      .max(Math.ceil((FILE_PROPOSAL_LIMITS.maxBlobBytes * 4) / 3) + 4)
      .describe(
        "The file's bytes, base64-encoded (standard base64; decoded size is capped).",
      ),
    mime: z
      .string()
      .min(1)
      .max(FILE_PROPOSAL_LIMITS.maxMimeChars)
      .optional()
      .describe(
        "Optional media type; inferred from the bytes/extension when omitted.",
      ),
  }),
  z.object({
    kind: z.literal("create-binary-path"),
    path: z
      .string()
      .min(1)
      .max(READ_LIMITS.maxPathChars)
      .describe(
        "Canonical IN-TREE path of the NEW binary file, e.g. /figures/logo.png.",
      ),
    srcPath: z
      .string()
      .min(1)
      .max(READ_LIMITS.maxPathChars)
      .describe(
        "ABSOLUTE path of the source file on the machine running the Galley kernel — the kernel reads its bytes locally (no base64 transfer). Decoded size is capped at the blob limit.",
      ),
    mime: z
      .string()
      .min(1)
      .max(FILE_PROPOSAL_LIMITS.maxMimeChars)
      .optional()
      .describe(
        "Optional media type; inferred from the file's bytes/extension when omitted.",
      ),
  }),
]);

export function proposalSpec<
  T extends typeof textOperation | typeof localOperation,
>(project: z.ZodString, operation: T) {
  return {
    title: "Propose project changes",
    description:
      "Create, edit, rename or soft-delete files in one atomic proposal. Use absolute project paths outside /.galley. " +
      "Each edit search must match exactly once. Ask mode waits for review. Auto mode may apply immediately after a checkpoint. " +
      "Check the returned status and use get_proposal to follow pending changes. " +
      (operation === localOperation
        ? "Add binary files using base64 or an absolute path on the kernel machine."
        : "New files must be text."),
    inputSchema: {
      project,
      previewId: previewIdParam,
      request: z
        .string()
        .min(1)
        .max(FILE_PROPOSAL_LIMITS.maxRequestChars)
        .describe("Short title shown on the review card."),
      ops: z.array(operation).min(1).max(FILE_PROPOSAL_LIMITS.maxOps),
      mailbox: z
        .literal("files")
        .optional()
        .describe(
          "Force file-set review for a single edit. Otherwise one edit uses single-file review.",
        ),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
  };
}

/** Choose the mailbox before enforcing its byte limits. No upload or publish until both gates pass. */
export function prepareProposal(
  surface: ToolSurface,
  request: string,
  ops: FileProposalOp[],
  previewId?: string,
  mailbox?: "files",
) {
  const first = ops[0];
  const proposal =
    ops.length === 1 && first?.kind === "edit" && mailbox !== "files"
      ? {
          kind: "single" as const,
          input: {
            filePath: first.path,
            baseText: first.baseText,
            proposedText: first.proposedText,
            blocks: first.blocks,
            request,
          },
          identity: { filePath: first.path },
        }
      : {
          kind: "file" as const,
          input: { request, ops },
          identity: {
            ops: ops.map((op) => ({
              kind: op.kind,
              path: op.path,
              ...(op.kind === "rename" ? { newPath: op.newPath } : {}),
            })),
          },
        };
  const violation =
    proposal.kind === "single"
      ? proposalSizeViolation(proposal.input)
      : fileProposalSizeViolation(proposal.input);
  if (violation !== null) {
    return {
      refusal: {
        status: "proposal_too_large",
        message: `No proposal was published: ${violation}. Propose a smaller change.`,
      },
    };
  }
  const stale = verifyPreview(surface, ops, previewId);
  return stale ? { refusal: stale } : proposal;
}
