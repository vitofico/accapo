import { organizeProject, type OrganizationSuggestion } from "@galley/agent";
import {
  applyAcceptedFileSetAsAgent,
  applyMinimalDiff,
  planFileProposalAccept,
} from "@galley/agent-apply";
import {
  authorOrigin,
  fileProposalSizeViolation,
  type CollabProject,
  type FileProposalOp,
} from "@galley/collab";
import type { Author, ProjectInput } from "@galley/shared";
import { snapshotAgentInput } from "./agent-check-input.js";
import {
  buildBinaryFilesInput,
  type ResolvedBinaryCache,
} from "./binary-files.js";

export interface OrganizationBase {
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
    revision: project.revision(),
    input: snapshotAgentInput({ ...input, binaryFiles }),
  };
}

export interface OrganizationDraft {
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
  return { revision: base.revision, input, ops: [...renames, ...changes] };
}

export interface OrganizationUndo {
  id: string;
  revision: string;
  undo: (author: Author) => void;
}

export async function acceptOrganization(
  project: CollabProject,
  draft: OrganizationDraft,
  canApply: () => boolean,
  checkpoint: () => Promise<string>,
): Promise<OrganizationUndo> {
  const guard = () => {
    if (!canApply() || project.revision() !== draft.revision)
      throw new Error(
        "The project or your access changed. Reopen Organize workspace to start again.",
      );
  };
  guard();
  if (!draft.ops.length) throw new Error("No changes to apply.");
  const id = await checkpoint();
  guard();
  const result = planFileProposalAccept(project.snapshot(), draft.ops);
  if (!result.ok) throw new Error(result.reason);
  applyAcceptedFileSetAsAgent(project, result.plan, `organize-${id}`);
  return organizationUndo(project, id, draft.ops);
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
