import * as Y from "yjs";
import {
  organizeProject,
  verifyOrganizationSource,
  type OrganizationSuggestion,
} from "@galley/agent";
import {
  applyAcceptedFileSetAsAgent,
  applyMinimalDiff,
  planFileProposalAccept,
} from "@galley/agent-apply";
import {
  authorOrigin,
  fileProposalSizeViolation,
  CollabProject,
  getThreads,
  sha256Hex,
  type ProjectSnapshot,
  type FileProposalOp,
} from "@galley/collab";
import type { Author, ProjectInput } from "@galley/shared";
import { projectThreadRange } from "./comment-destination.js";
import { snapshotAgentInput } from "./agent-check-input.js";
import {
  buildBinaryFilesInput,
  type ResolvedBinaryCache,
} from "./binary-files.js";

export interface OrganizationBase {
  guid: string;
  input: ProjectInput;
  revision: string;
}

export function captureOrganization(
  project: CollabProject,
  cache: ResolvedBinaryCache,
): OrganizationBase {
  const snapshot = project.snapshot();
  const input = project.toProjectInput(snapshot);
  if (!input)
    throw new Error(
      "Choose a main file and resolve any duplicate paths first.",
    );
  const binaryFiles = buildBinaryFilesInput(snapshot.binaryFiles, cache);
  if (
    binaryFiles.length !==
    (snapshot.binaryFiles ?? []).filter((file) => !file.deleted).length
  )
    throw new Error(
      "Some assets are still unavailable. Wait for them to sync and try again.",
    );
  return {
    guid: project.doc.guid,
    revision: project.revision(),
    input: snapshotAgentInput({ ...input, binaryFiles }),
  };
}

export interface OrganizationDraft {
  base: OrganizationBase;
  suggestion: OrganizationSuggestion;
  revision: string;
  input: ProjectInput;
  ops: FileProposalOp[];
}

/** Only deterministic changes to the captured source reach review or Accept.
 * A moved module can also need its own relative references repaired. Validate
 * moves and text separately because mailbox records require unique paths.
 * Resolve both together against the same snapshot at Accept. */
export function prepareOrganization(
  base: OrganizationBase,
  suggestion: OrganizationSuggestion,
): OrganizationDraft {
  const input = organizeProject(base.input, suggestion);
  const moves = new Map(suggestion.moves.map(({ from, to }) => [from, to]));
  const renames: FileProposalOp[] = suggestion.moves.map(({ from, to }) => ({
    kind: "rename",
    path: from,
    newPath: to,
    baseText: "",
    proposedText: "",
    blocks: [],
  }));
  const originals = new Map(
    base.input.files.map((file) => [moves.get(file.path) ?? file.path, file]),
  );
  const changes: FileProposalOp[] = [];
  for (const file of input.files) {
    const original = originals.get(file.path);
    if (original?.text === file.text) continue;
    changes.push({
      kind: original ? "edit" : "create",
      path: original?.path ?? file.path,
      baseText: original?.text ?? "",
      proposedText: file.text,
      blocks: [],
    });
  }
  for (const ops of [renames, changes]) {
    if (!ops.length) continue;
    const problem = fileProposalSizeViolation({
      request: "Organize workspace",
      ops,
    });
    if (problem) throw new Error(`Try fewer changes. ${problem}`);
  }
  return {
    base,
    suggestion,
    revision: base.revision,
    input,
    ops: [...renames, ...changes],
  };
}

export interface OrganizationUndo {
  id: string;
  revision: string;
  undo: (author: Author) => void;
}

function requireCurrent(
  project: CollabProject,
  draft: OrganizationDraft,
  allowed = true,
) {
  if (
    !allowed ||
    project.doc.guid !== draft.base.guid ||
    project.revision() !== draft.revision
  )
    throw new Error(
      "The project or your access changed. Reopen Organize workspace to start again.",
    );
}

async function checkAssets(
  snapshot: ProjectSnapshot,
  draft: OrganizationDraft,
  signal?: AbortSignal,
) {
  const moves = new Map(
    draft.suggestion.moves.map(({ from, to }) => [from, to]),
  );
  const before = new Map(
    draft.base.input.binaryFiles?.map((file) => [file.path, file.bytes]),
  );
  const after = new Map(
    draft.input.binaryFiles?.map((file) => [file.path, file.bytes]),
  );
  const assets = (snapshot.binaryFiles ?? []).filter((asset) => !asset.deleted);
  if (
    assets.length !== before.size ||
    assets.length !== after.size ||
    assets.length !== (draft.base.input.binaryFiles?.length ?? 0) ||
    assets.length !== (draft.input.binaryFiles?.length ?? 0)
  )
    throw new Error(
      "The set of assets changed. Reopen Organize workspace to start again.",
    );
  for (const asset of assets) {
    const source = before.get(asset.path);
    const candidate = after.get(moves.get(asset.path) ?? asset.path);
    signal?.throwIfAborted();
    if (
      !source ||
      !candidate ||
      source.length !== asset.size ||
      candidate.length !== asset.size ||
      (await sha256Hex(source)) !== asset.hash ||
      (candidate !== source && (await sha256Hex(candidate)) !== asset.hash)
    )
      throw new Error(
        `The asset ${asset.path} failed its SHA-256 integrity check.`,
      );
  }
}

// Compare file identity as well as contents. Undo leaves only the newly
// created sections in the trash. Previously deleted files must stay intact.
function checkTree(
  original: ProjectSnapshot,
  actual: ProjectSnapshot,
  draft: OrganizationDraft,
  undone: boolean,
) {
  const fail = () => {
    throw new Error(
      "The organization rehearsal did not preserve the project. Try fewer changes.",
    );
  };
  const moves = new Map(
    draft.suggestion.moves.map(({ from, to }) => [from, to]),
  );
  const pathFor = (file: { path: string; deleted: boolean }) =>
    undone || file.deleted ? file.path : (moves.get(file.path) ?? file.path);
  const texts = new Map(
    draft.input.files.map((file) => [file.path, file.text]),
  );
  const files = new Map(actual.files.map((file) => [file.fileId, file]));
  if (actual.mainFileId !== original.mainFileId || actual.duplicatePaths.length)
    fail();
  for (const file of original.files) {
    const next = files.get(file.fileId);
    const path = pathFor(file);
    if (
      !next ||
      next.deleted !== file.deleted ||
      next.path !== path ||
      next.text !== (undone || file.deleted ? file.text : texts.get(path))
    )
      fail();
    files.delete(file.fileId);
  }
  const created = new Set(
    draft.suggestion.sections.map((section) => section.to),
  );
  for (const file of files.values()) {
    if (
      !created.delete(file.path) ||
      file.deleted !== undone ||
      file.text !== texts.get(file.path)
    )
      fail();
  }
  if (created.size) fail();
  const assets = new Map(
    actual.binaryFiles?.map((file) => [file.fileId, file]),
  );
  for (const file of original.binaryFiles ?? []) {
    const next = assets.get(file.fileId);
    if (
      !next ||
      next.path !== pathFor(file) ||
      next.deleted !== file.deleted ||
      next.hash !== file.hash ||
      next.size !== file.size ||
      next.mime !== file.mime
    )
      fail();
    assets.delete(file.fileId);
  }
  if (assets.size) fail();
}

function anchoredText(project: CollabProject, snapshot: ProjectSnapshot) {
  const result = new Map<string, string>();
  const threads = getThreads(project);
  if (!threads.length) return result;
  const liveIds = new Map<string, number>();
  snapshot.files.forEach((file, index) => {
    if (!file.deleted) liveIds.set(file.fileId, index);
  });
  for (const thread of threads) {
    const index = liveIds.get(thread.fileId);
    if (index === undefined) continue;
    const range = projectThreadRange(project, thread, liveIds);
    if (range)
      result.set(
        thread.id,
        snapshot.files[index]!.text.slice(range.from, range.to),
      );
  }
  return result;
}

// Rehearse the same merge and Undo that the writer will use. Capture the
// forward delta before reversing it, so Apply never has to regenerate it.
function stageOrganization(
  project: CollabProject,
  draft: OrganizationDraft,
  id: string,
) {
  const snapshot = project.snapshot();
  const before = project.toProjectInput(snapshot);
  if (!before)
    throw new Error("Resolve duplicate paths and select a main file first.");
  verifyOrganizationSource(
    { ...before, binaryFiles: draft.base.input.binaryFiles ?? [] },
    draft.input,
    draft.suggestion,
  );
  const ops = structuredClone(draft.ops);
  if (!ops.length) throw new Error("No changes to apply.");
  const result = planFileProposalAccept(snapshot, ops);
  if (!result.ok) throw new Error(result.reason);
  const scratch = new CollabProject();
  try {
    scratch.applyUpdate(project.encodeState());
    const anchors = anchoredText(scratch, snapshot);
    const check = (undone: boolean) => {
      const actual = scratch.snapshot();
      checkTree(snapshot, actual, draft, undone);
      const current = anchoredText(scratch, actual);
      for (const [thread, text] of anchors)
        if (current.get(thread) !== text)
          throw new Error(
            "A comment would lose its selected text. Exclude the change affecting that file and check again.",
          );
    };
    applyAcceptedFileSetAsAgent(scratch, result.plan, `organize-${id}`);
    check(false);
    const update = Y.encodeStateAsUpdate(
      scratch.doc,
      Y.encodeStateVector(project.doc),
    );
    organizationUndo(scratch, id, ops).undo({
      kind: "human",
      userId: "rehearsal",
    });
    check(true);
    return { update, ops };
  } finally {
    scratch.destroy();
  }
}

export async function rehearseOrganization(
  project: CollabProject,
  draft: OrganizationDraft,
  signal: AbortSignal,
) {
  requireCurrent(project, draft);
  await checkAssets(project.snapshot(), draft, signal);
  signal.throwIfAborted();
  requireCurrent(project, draft);
  stageOrganization(project, draft, "review");
}

export async function acceptOrganization(
  project: CollabProject,
  draft: OrganizationDraft,
  canApply: () => boolean,
  checkpoint: () => Promise<string>,
): Promise<OrganizationUndo> {
  const guard = () => requireCurrent(project, draft, canApply());
  guard();
  if (!draft.ops.length) throw new Error("No changes to apply.");
  const id = await checkpoint();
  guard();
  await checkAssets(project.snapshot(), draft);
  guard();
  const { update, ops } = stageOrganization(project, draft, id);
  guard();
  project.applyUpdate(update);
  return organizationUndo(project, id, ops);
}

// Undo the exact transaction while its revision is current. Restoring a tree
// by path would recreate moved files with different IDs and orphan comments.
function organizationUndo(
  project: CollabProject,
  id: string,
  ops: FileProposalOp[],
): OrganizationUndo {
  const revision = project.revision();
  const moved = new Map(
    ops
      .filter((op) => op.kind === "rename")
      .map((op) => [op.path, op.newPath!]),
  );
  const inverse = ops.map((op): FileProposalOp => {
    if (op.kind === "rename")
      return { ...op, path: op.newPath!, newPath: op.path };
    if (op.kind === "create")
      return { ...op, kind: "delete", proposedText: "" };
    return {
      ...op,
      path: moved.get(op.path) ?? op.path,
      baseText: op.proposedText,
      proposedText: op.baseText,
    };
  });
  return {
    id,
    revision,
    undo(author) {
      if (project.revision() !== revision)
        throw new Error(
          "The project changed. Compare the saved checkpoint in History before restoring again.",
        );
      const result = planFileProposalAccept(project.snapshot(), inverse);
      if (!result.ok) throw new Error(result.reason);
      const { edits, deletes, renames } = result.plan;
      project.doc.transact(() => {
        for (const edit of edits)
          project.transactFile(
            edit.fileId,
            (text) => applyMinimalDiff(text, edit.source),
            author,
          );
        for (const move of renames)
          if (move.binary)
            project.renameBinary(move.fileId, move.newPath, author);
          else project.rename(move.fileId, move.newPath, author);
        for (const file of deletes) project.delete(file.fileId, author);
      }, authorOrigin(author));
    },
  };
}
