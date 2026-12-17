import { expect, it } from "vitest";
import {
  CollabProject,
  deriveProposalKey,
  fileToSignable,
  getFileProposal,
  publishFileProposal,
  signProposal,
  verifyProposal,
  type FileProposalOp,
  type ProposalScope,
} from "@galley/collab";
import { acceptFileProposal } from "@galley/agent-apply";
import { buildTextOp } from "./propose-build.js";
import { createToolSurface } from "./surface.js";
import { fileSetChange } from "./hosted/auto-apply.js";

const author = { kind: "human", userId: "owner" } as const;
const path = "/notes.typ";
const asset = {
  type: "binary",
  hash: "a".repeat(64),
  size: 2,
  mime: "image/png",
} as const;
const scope: ProposalScope = {
  grantId: "g",
  controlRoom: "c",
  syncUrl: "https://sync.example",
  projectId: "p",
  shareRoom: "r",
  mailbox: "mcpFileProposals",
};

function build(
  project: CollabProject,
  kind: "delete" | "rename",
): FileProposalOp {
  const surface = createToolSurface(project, path, author);
  const built = buildTextOp(
    surface,
    kind === "delete" ? { kind, path } : { kind, path, newPath: "/new.typ" },
    new Set([path]),
  );
  if ("refusal" in built) throw new Error(String(built.refusal.message));
  return built.op;
}

it.each(["rename", "delete"] as const)(
  "rechecks identity and revision for %s on both apply paths",
  async (kind) => {
    const project = new CollabProject();
    const id = project.create(path, "old", author);
    const op = build(project, kind);
    const request = "reorganize";
    const ops: FileProposalOp[] = [
      {
        kind: "create",
        path: "/extra.typ",
        baseText: "",
        proposedText: "extra",
        blocks: [],
      },
      op,
    ];
    const proposal = await publishFileProposal(
      project,
      { request, ops },
      author,
    );
    const record = getFileProposal(project, proposal)!;
    const accept = () =>
      acceptFileProposal(record, {
        project,
        blobStore: null,
        canMutate: () => true,
      });
    const hosted = fileSetChange(request, record.ops);
    async function conflict() {
      expect(await accept()).toMatchObject({
        applied: false,
        reason: "conflict",
      });
      expect(hosted.apply(project)).toMatchObject({ ok: false });
      expect(
        project.snapshot().files.some((f) => f.path === "/extra.typ"),
      ).toBe(false);
    }
    project.transactFile(id, (t) => t.insert(0, "new "), author);
    await conflict();
    project.delete(id, author);
    const replacement = project.create(path, "old", author);
    await conflict();
    project.delete(replacement, author);
    project.createBinary(path, asset, author);
    await conflict();
    project.destroy();
  },
);

it("preserves binary identity through signing and rejects altered targets or unbound legacy moves", async () => {
  const project = new CollabProject();
  const fileId = project.createBinary(path, asset, author);
  const op = build(project, "rename");
  const key = await deriveProposalKey(new Uint8Array(32).fill(1), scope);
  const id = await publishFileProposal(
    project,
    { request: "move", ops: [op] },
    author,
    (record) => signProposal(key, scope, record),
  );
  const record = getFileProposal(project, id)!;
  expect(record.ops[0]?.expectedTarget).toEqual({
    kind: "binary",
    fileId,
    hash: asset.hash,
  });
  const valid = (ops: FileProposalOp[]) =>
    verifyProposal(
      key,
      scope,
      fileToSignable({ ...record, ops }, record.seq),
      record.sig!,
    );
  expect(await valid(record.ops)).toBe(true);
  for (const expectedTarget of [
    { kind: "binary", fileId: "other", hash: asset.hash },
    { kind: "binary", fileId, hash: "b".repeat(64) },
    undefined,
  ] as const) {
    const { expectedTarget: _, ...legacy } = op;
    const ops = [expectedTarget ? { ...legacy, expectedTarget } : legacy];
    expect(await valid(ops)).toBe(false);
    expect(fileSetChange("move", ops).apply(project)).toMatchObject({
      ok: false,
    });
  }
  expect(fileSetChange("move", record.ops).apply(project)).toEqual({
    ok: true,
  });
  expect(project.snapshot().binaryFiles?.[0]?.path).toBe("/new.typ");
  project.destroy();
});
