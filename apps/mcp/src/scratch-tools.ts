import { createHash } from "node:crypto";
import type { ToolSink } from "./catalog.js";
import { z } from "zod";
import { FILE_PROPOSAL_LIMITS, type FileProposalOp } from "@galley/collab";
import {
  buildScratchProject,
  pendingScratchOps,
  scratchDigestSource,
} from "@galley/agent-apply";
import {
  resolveHostedAssets,
  type HostedAssetReader,
} from "./hosted/compile-assets.js";
import { CompileServiceError, compileFailureCode } from "./compile-client.js";
import {
  buildTextOp,
  claimPath,
  TEXT_OP_SCHEMAS,
  type TextOpInput,
} from "./propose-build.js";
import {
  withLiveness,
  type ReadBinding,
  type ToolResult,
} from "./read-tools.js";
import type { KernelTools } from "./server.js";
import type { ToolSurface } from "./surface.js";

export type ScratchRequest = { ops: TextOpInput[] } | { proposalId: string };
export interface PreviewBinding
  extends ReadBinding, Pick<KernelTools, "compileBrowser" | "compileService"> {
  hosted?: { roomId: string; readAsset?: HostedAssetReader };
}
export const previewIdParam = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional()
  .describe(
    "Optional fingerprint from a passing preview_changes. Refuse if the project or operations changed.",
  );

function digest(
  view: NonNullable<ReturnType<ToolSurface["previewSnapshot"]>>,
  ops: FileProposalOp[],
) {
  return createHash("sha256")
    .update(scratchDigestSource(view, ops))
    .digest("hex");
}

export const STALE_PREVIEW = {
  status: "stale_preview",
  message:
    "No proposal published. Preview these exact text operations against the current project again.",
};

// An optimistic precondition only. It never grants permission to apply a change.
export function verifyPreview(
  surface: ToolSurface,
  ops: FileProposalOp[],
  id?: string,
) {
  if (!id) return null;
  const view = surface.previewSnapshot();
  if (
    !ops.some((o) => o.kind === "create-binary") &&
    view &&
    digest(view, ops) === id
  )
    return null;
  return STALE_PREVIEW;
}

function pending(surface: ToolSurface, id: string) {
  const single = surface.getProposal(id),
    multi = surface.getFileProposal(id);
  if (single && multi) return;
  const record = single ?? multi;
  return record?.status === "pending" ? pendingScratchOps(record) : undefined;
}

async function preview(
  b: PreviewBinding,
  request: ScratchRequest,
): Promise<ToolResult> {
  const reply = (value: Record<string, unknown>) =>
    withLiveness(b, { target: "scratch", ...value });
  const { surface } = b;
  let ops: FileProposalOp[] = [];
  if ("proposalId" in request) {
    const found = pending(surface, request.proposalId);
    if (!found) {
      const verdict = surface.proposalStatus(request.proposalId);
      return reply({
        status: "not_pending",
        message:
          verdict === "accepted" || verdict === "rejected"
            ? `This proposal was already ${verdict}. Read the current files, then preview new ops.`
            : "No pending proposal with this id can be checked. Use get_proposal to see its status.",
      });
    }
    ops = found;
  } else {
    const seen = new Set<string>();
    for (const op of request.ops) {
      const refusal = claimPath(seen, op.path);
      if (refusal) return reply(refusal);
      const built = buildTextOp(surface, op, seen);
      if ("refusal" in built) return reply(built.refusal);
      ops.push(built.op);
    }
  }
  const view = surface.previewSnapshot();
  if (!view)
    return reply({
      status: "incomplete_inputs",
      message:
        "Preview requires at most 500 live files and 8 Mi UTF-16 code units.",
    });
  const revision = surface.revision();
  const scratch = buildScratchProject(view, ops);
  if (!scratch.ok)
    return reply({ status: "conflict", message: scratch.reason });
  const previewId = digest(view, ops);
  const stale = () =>
    reply({
      status: "stale_preview",
      message:
        "The draft and live project could not be matched. Refresh and retry.",
    });
  const unavailable = () =>
    reply({
      status: "not_configured",
      message:
        "No compiler can check this draft. Ask the user to open the project in Accapo or to configure a compile service.",
    });
  try {
    let checked;
    let source;
    if (b.compileBrowser && (!b.compileService || scratch.assets.length)) {
      const result = await b.compileBrowser(request);
      if ("unavailable" in result) return unavailable();
      if ("error" in result)
        return reply({
          status: result.code ?? "compile_unavailable",
          message: result.error.slice(0, 512),
        });
      if (result.scratchDigest !== previewId) return stale();
      source = "browser";
      checked = result;
    } else {
      if (!b.compileService) return unavailable();
      const resolved = await resolveHostedAssets(
        scratch.input,
        scratch.assets,
        b.hosted?.roomId ?? "",
        b.hosted?.readAsset,
      );
      if (!resolved.ok)
        return reply({
          status: resolved.status,
          message:
            "Some project assets could not be read, so the draft was not checked. Ask the user to add the files in missing again.",
          missing: resolved.missing.slice(0, 20),
        });
      source = b.hosted ? "server" : "loopback";
      checked = await b.compileService.check(resolved.input);
    }
    if (surface.revision() !== revision) return stale();
    return reply({
      status: "checked",
      source,
      mainFile: scratch.input.main,
      ok: checked.ok,
      pageCount: checked.pageCount,
      diagnostics: checked.diagnostics.slice(0, 32).map((d) => ({
        severity: d.severity,
        message: d.message.slice(0, 1500),
        path: d.path?.slice(0, 512),
        span: d.span,
        hints: d.hints?.slice(0, 4).map((h) => h.slice(0, 512)),
      })),
      truncated: checked.diagnostics.length > 32,
      ...(checked.ok
        ? { previewId }
        : {
            nextAction:
              "Revise the complete operations against the unchanged live source and call preview_changes again.",
          }),
    });
  } catch (error) {
    const reason =
      error instanceof CompileServiceError ? `: ${error.message}` : "";
    return reply({
      status: compileFailureCode(error),
      message: `Scratch compilation failed${reason}. No changes were published.`,
    });
  }
}

export function registerScratchTools(
  server: ToolSink,
  onProject: (
    tool: string,
    project: string,
    run: (binding: PreviewBinding) => Promise<ToolResult>,
  ) => Promise<ToolResult>,
) {
  server.registerTool(
    "preview_changes",
    {
      title: "Compile an unpublished draft or pending proposal",
      description:
        "Supply either ops (as in propose_changes, excluding binary uploads) or a pending proposalId. Compiles a scratch copy without changing files or publishing. Correct errors by retrying with complete revised ops. Pass a successful previewId to propose_changes with the same edits. Paired browser drafts travel over the control channel (16 KiB request limit).",
      inputSchema: {
        project: z.string().min(1).max(256),
        ops: z
          .array(z.discriminatedUnion("kind", [...TEXT_OP_SCHEMAS]))
          .min(1)
          .max(FILE_PROPOSAL_LIMITS.maxOps)
          .optional(),
        proposalId: z.string().min(1).max(256).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ project, ops, proposalId }) =>
      onProject("preview_changes", project, (b) => {
        if (ops && !proposalId) return preview(b, { ops });
        if (!ops && proposalId) return preview(b, { proposalId });
        return Promise.resolve(
          withLiveness(b, {
            status: "invalid_request",
            message: "Supply exactly one of ops or proposalId.",
          }),
        );
      }),
  );
}
