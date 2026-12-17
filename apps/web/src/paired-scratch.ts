import { applyEdits } from "@galley/agent";
import { buildScratchProject, pendingScratchOps, scratchDigestSource } from "@galley/agent-apply";
import {
  FILE_PROPOSAL_LIMITS, getFileProposal, getProposal, sha256Hex,
  type CollabProject, type FileProposalOp, type ProjectSnapshot,
} from "@galley/collab";
import { isSafeProjectPath, type CheckResult, type EditBlock, type ProjectInput } from "@galley/shared";
import type { CompileDiagnostics, OpenProjectRefusal } from "./control-responder.js";

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();
const clip = (value: string, limit: number) => value.length > limit ? value.slice(0, limit - 1) + "…" : value;
let checking = false;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safePath(value: unknown): value is string {
  return typeof value === "string" && value.length <= FILE_PROPOSAL_LIMITS.maxPathChars && isSafeProjectPath(value);
}

/** Rebuild the edit from raw blocks. Never trust a peer-supplied result or target identity. */
function rebuild(view: ProjectSnapshot, raw: unknown): FileProposalOp | null {
  if (!isObject(raw) || !safePath(raw.path)) return null;
  const { kind, path } = raw;
  if (kind === "create" && typeof raw.text === "string")
    return { kind, path, baseText: "", proposedText: raw.text, blocks: [] };
  const text = view.files.find(f => !f.deleted && f.path === path);
  const binary = view.binaryFiles?.find(f => !f.deleted && f.path === path);
  if (kind === "rename" || kind === "delete") {
    if (!text && !binary) return null;
    const target = text
      ? { kind: "text" as const, fileId: text.fileId }
      : { kind: "binary" as const, fileId: binary!.fileId, hash: binary!.hash };
    const op: FileProposalOp = {
      kind, path, baseText: text?.text ?? "", proposedText: "", blocks: [], expectedTarget: target,
    };
    if (kind === "rename") {
      if (!safePath(raw.newPath)) return null;
      op.newPath = raw.newPath;
    }
    return op;
  }
  if (kind !== "edit" || !text || !Array.isArray(raw.edits) ||
      !raw.edits.length || raw.edits.length > FILE_PROPOSAL_LIMITS.maxBlocks) return null;
  const blocks: EditBlock[] = [];
  for (const edit of raw.edits) {
    if (!isObject(edit) || typeof edit.search !== "string" || typeof edit.replace !== "string") return null;
    blocks.push({ search: edit.search, replace: edit.replace });
  }
  const result = applyEdits(text.text, blocks);
  return result.ok ? { kind, path, blocks, baseText: text.text, proposedText: result.source } : null;
}

function resolveOps(project: CollabProject, view: ProjectSnapshot, scratch: unknown): FileProposalOp[] | null {
  if (!isObject(scratch) || Object.keys(scratch).length !== 1) return null;
  if (typeof scratch.proposalId === "string" && scratch.proposalId.length > 0 && scratch.proposalId.length <= 256) {
    const single = getProposal(project, scratch.proposalId);
    const multi = getFileProposal(project, scratch.proposalId);
    const record = single ?? multi;
    return record?.status === "pending" && !(single && multi) ? pendingScratchOps(record) : null;
  }
  if (!Array.isArray(scratch.ops) || !scratch.ops.length || scratch.ops.length > FILE_PROPOSAL_LIMITS.maxOps)
    return null;
  const ops: FileProposalOp[] = [];
  for (const raw of scratch.ops) {
    const op = rebuild(view, raw);
    if (!op) return null;
    ops.push(op);
  }
  return ops;
}

interface ScratchCompiler {
  check(input: ProjectInput): Promise<CheckResult>;
  dispose(): void;
}

/** One isolated worker at a time per tab. Keep the live project out of it. */
export async function checkPairedScratch(
  project: CollabProject,
  scratch: unknown,
  readAsset: (hash: string) => Promise<Uint8Array | undefined>,
  createLocalWorker: () => Promise<ScratchCompiler>,
): Promise<CompileDiagnostics | OpenProjectRefusal> {
  if (checking) return { refused: "A scratch check is still running." };
  checking = true;
  try {
    const revision = project.revision();
    const view = project.previewSnapshot();
    if (!view) return { refused: "The live project cannot fit a complete scratch preview." };
    let remaining = MAX_INPUT_BYTES;
    const tooLarge = { refused: "Scratch inputs exceed the 4 MiB limit." };
    for (const file of view.files) {
      if (file.text.length > remaining || (remaining -= encoder.encode(file.text).length) < 0) return tooLarge;
    }
    const ops = resolveOps(project, view, scratch);
    if (!ops)
      return { refused: "Scratch operations are invalid or no longer pending." };
    const built = buildScratchProject(view, ops);
    if (!built.ok) return { refused: "Scratch changes conflict with the current project." };
    remaining = MAX_INPUT_BYTES;
    for (const file of built.input.files) {
      remaining -= encoder.encode(file.text).length;
      if (remaining < 0) return tooLarge;
    }
    const binaryFiles: NonNullable<ProjectInput["binaryFiles"]> = [];
    for (const asset of built.assets) {
      if (!view.binaryFiles?.some(f => !f.deleted && f.fileId === asset.fileId && f.hash === asset.hash &&
          f.size === asset.size) || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > remaining)
        return { refused: "Scratch asset is unavailable or too large." };
      remaining -= asset.size;
      const bytes = await readAsset(asset.hash);
      if (!bytes || bytes.length !== asset.size || await sha256Hex(bytes) !== asset.hash)
        return { refused: "Scratch asset is missing or changed." };
      binaryFiles.push({ path: asset.path, bytes });
    }
    const scratchDigest = await sha256Hex(encoder.encode(scratchDigestSource(view, ops)));
    const worker = await createLocalWorker();
    try {
      const result = await worker.check({ ...built.input, ...(binaryFiles.length ? { binaryFiles } : {}) });
      if (revision !== project.revision()) return { refused: "Project changed during scratch check." };
      // Send one more than the kernel's 32 displayed items so it can signal
      // truncation. Even fully JSON-escaped rows fit the 256 KiB control cap.
      const diagnostics = result.diagnostics.slice(0, 33).map(d => ({
        severity: d.severity,
        message: clip(d.message, 768),
        ...(d.path !== undefined ? { path: clip(d.path, 512) } : {}),
      }));
      return { ok: result.ok, diagnostics, pageCount: result.pageCount, scratchDigest };
    } finally {
      worker.dispose();
    }
  } catch {
    return { refused: "The local scratch compiler is unavailable." };
  } finally {
    checking = false;
  }
}
