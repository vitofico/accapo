import {
  fileProposalSizeViolation,
  type BinaryFileSnapshot,
  type FileProposalOp,
  type FileProposalRecord,
  type ProjectSnapshot,
  type ProposalRecord,
} from "@galley/collab";
import type { ProjectInput } from "@galley/shared";
import { planMailboxFileProposalAccept } from "./file-proposal-accept.js";

export function pendingScratchOps(
  record: ProposalRecord | FileProposalRecord,
): FileProposalOp[] {
  if ("ops" in record) return record.ops;
  const { filePath: path, baseText, proposedText, blocks } = record;
  return [{ kind: "edit", path, baseText, proposedText, blocks }];
}

// Canonical across browser and kernel replicas, independent of object key order.
export function scratchDigestSource(
  view: ProjectSnapshot,
  ops: FileProposalOp[],
): string {
  return JSON.stringify([
    "scratch-v1",
    view.mainFileId,
    view.files.filter((f) => !f.deleted).map((f) => [f.fileId, f.path, f.text]),
    view.binaryFiles
      ?.filter((f) => !f.deleted)
      .map((f) => [f.fileId, f.path, f.hash, f.size, f.mime]) ?? [],
    ops.map((o) => [
      o.kind,
      o.path,
      o.newPath,
      o.baseText,
      o.proposedText,
      o.blocks.map((b) => [b.search, b.replace]),
      o.expectedTarget?.kind,
      o.expectedTarget?.fileId,
      o.expectedTarget?.kind === "binary" ? o.expectedTarget.hash : null,
    ]),
  ]);
}

/** Project the real Accept plan into compiler inputs without opening a CRDT transaction. */
export function buildScratchProject(
  view: ProjectSnapshot,
  ops: FileProposalOp[],
):
  | { ok: true; input: ProjectInput; assets: BinaryFileSnapshot[] }
  | { ok: false; reason: string } {
  const violation = fileProposalSizeViolation({ request: "preview", ops });
  if (violation) return { ok: false, reason: String(violation) };
  if (view.duplicatePaths.length)
    return { ok: false, reason: "Duplicate project paths" };
  const result = planMailboxFileProposalAccept(view, ops);
  if (!result.ok) return result;
  const { plan } = result;
  if (plan.binaryCreates.length)
    return { ok: false, reason: "Preview cannot access staged binary uploads" };
  const removed = new Set(plan.deletes.map((f) => f.fileId));
  const names = new Map(plan.renames.map((f) => [f.fileId, f.newPath]));
  const edits = new Map(plan.edits.map((f) => [f.fileId, f.source]));
  const kept = (f: { fileId: string; deleted: boolean }) =>
    !f.deleted && !removed.has(f.fileId);
  const files = view.files.filter(kept);
  const main = files.find((f) => f.fileId === view.mainFileId);
  if (!main) return { ok: false, reason: "Preview requires a live main file" };
  const path = (f: { fileId: string; path: string }) =>
    names.get(f.fileId) ?? f.path;
  const input: ProjectInput = {
    kind: "project",
    main: path(main),
    files: [
      ...files.map((f) => ({
        path: path(f),
        text: edits.get(f.fileId) ?? f.text,
      })),
      ...plan.creates,
    ],
  };
  if (
    input.files.reduce((sum, f) => sum + f.text.length + f.path.length, 0) >
    8 * 1024 * 1024
  )
    return { ok: false, reason: "Preview exceeds the project text limit" };
  return {
    ok: true,
    input,
    assets: (view.binaryFiles ?? [])
      .filter(kept)
      .map((f) => ({ ...f, path: path(f) })),
  };
}
