import { describe, expect, it, vi } from "vitest";
import {
  CollabProject, getProposal, publishProposal, publishFileProposal, resolveProposal, sha256Hex,
} from "@galley/collab";
import type { ProjectInput } from "@galley/shared";
import { checkPairedScratch } from "./paired-scratch.js";
import { answerCompileRequest } from "./control-responder.js";

const owner = { kind: "human", userId: "owner" } as const;
const agent = { kind: "agent", runId: "mcp" } as const;
const path = "/main.typ";
const edit = { kind: "edit", path, edits: [{ search: "hello", replace: "#broken(" }] };
const scratch = { ops: [edit] };

function setup() {
  const project = new CollabProject();
  project.seedIfPristine([{ path, text: "hello" }], path, owner);
  const read = vi.fn(async (_hash: string): Promise<Uint8Array | undefined> => undefined);
  const worker = {
    check: vi.fn(async (_input: ProjectInput) => ({
      ok: false, diagnostics: [{ severity: "error" as const, message: "Unclosed delimiter" }],
      pageCount: null, durationMs: 1,
    })),
    dispose: vi.fn(),
  };
  const init = vi.fn(async () => worker);
  const check = (args: unknown) => checkPairedScratch(project, args, read, init);
  return { project, worker, read, check, init };
}

describe("paired scratch diagnostics", () => {
  it("binds the compile response to the edit and never falls back to live diagnostics", async () => {
    const { project, worker, check } = setup();
    const before = project.encodeState();
    const request = { id: "request-1", op: "compile", createdAt: 0, params: { projectId: "p", scratch } };
    const result = await answerCompileRequest(request, async (_, input) => check(input));
    expect(result).toMatchObject({ ok: true, result: {
      scratchDigest: expect.stringMatching(/^[a-f0-9]{64}$/), ok: false, diagnostics: [{ message: "Unclosed delimiter" }],
    } });
    expect(worker.check).toHaveBeenCalledWith({ kind: "project", main: path, files: [{ path, text: "#broken(" }] });
    expect(worker.dispose).toHaveBeenCalledOnce();
    expect(project.encodeState()).toEqual(before);
    const stale = await answerCompileRequest(request, async () => ({ ok: true, pageCount: 1, diagnostics: [] }));
    expect(stale.ok).toBe(false);
  });

  it("rebuilds safe file operations on a scratch copy, including the renamed main", async () => {
    const { project, worker, check } = setup();
    project.create("/extra.typ", "remove", owner);
    const before = project.encodeState();
    await check({ ops: [
      { kind: "delete", path: "/extra.typ" }, { kind: "rename", path, newPath: "/new.typ" },
      { kind: "create", path: "/intro.typ", text: "section" },
    ] });
    expect(worker.check).toHaveBeenCalledWith({
      kind: "project", main: "/new.typ", files: [
        { path: "/new.typ", text: "hello" }, { path: "/intro.typ", text: "section" },
      ],
    });
    expect(project.encodeState()).toEqual(before);
  });

  it("previews only pending proposals and never resolves one", async () => {
    const { project, worker, check } = setup();
    const proposalId = await publishProposal(project, {
      filePath: path, baseText: "hello", proposedText: "#broken(", blocks: edit.edits, request: "preview",
    }, agent);
    const single = await check({ proposalId });
    expect(single).toEqual(await check(scratch));
    expect(getProposal(project, proposalId)?.status).toBe("pending");
    resolveProposal(project, proposalId, "rejected", owner);
    expect(await check({ proposalId })).toHaveProperty("refused");
    const id = await publishFileProposal(project, { request: "preview", ops: [
      { kind: "create", path: "/new.typ", baseText: "", proposedText: "new", blocks: [] },
    ] }, agent);
    expect(await check({ proposalId: id })).toHaveProperty("scratchDigest");
    expect(worker.check).toHaveBeenCalledTimes(3);
  });

  it("rejects malformed, ambiguous or unsafe inputs without starting a worker", async () => {
    const { init, read, check } = setup();
    for (const candidate of [
      null, { ops: [] }, { ops: [edit, edit] }, { ...scratch, proposalId: "x" },
      { ops: [{ ...edit, path: "/.galley/hidden" }] }, { ops: [{ kind: "rename", path, newPath: "/../a" }] },
      { ops: [{ ...edit, edits: [{ search: "absent", replace: "oops" }] }] },
      { ops: [{ kind: "create-binary", path: "/a.png" }] },
    ]) expect(await check(candidate)).toHaveProperty("refused");
    expect(init).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("verifies live asset bytes and refuses staged binary creates without looking them up", async () => {
    const { project, worker, read, check } = setup();
    const bytes = new Uint8Array([1, 2]);
    const asset = { type: "binary" as const, size: 2, mime: "image/png", hash: await sha256Hex(bytes) };
    const id = await publishFileProposal(project, { request: "staged", ops: [
      { kind: "create-binary", path: "/staged.png", binaryAsset: asset, baseText: "", proposedText: "", blocks: [] },
    ] }, agent);
    expect(await check({ proposalId: id })).toHaveProperty("refused");
    expect(read).not.toHaveBeenCalled();
    project.createBinary("/photo.png", asset, owner);
    read.mockResolvedValueOnce(new Uint8Array([1, 3])).mockResolvedValueOnce(bytes);
    expect(await check(scratch)).toHaveProperty("refused");
    expect(await check(scratch)).toHaveProperty("scratchDigest");
    expect(worker.check).toHaveBeenCalledWith(expect.objectContaining({ binaryFiles: [{ path: "/photo.png", bytes }] }));
  });

  it("bounds diagnostics within the control mailbox even after JSON escaping", async () => {
    const { worker, check } = setup();
    worker.check.mockResolvedValueOnce({
      ok: false, pageCount: null, durationMs: 1,
      diagnostics: Array.from({ length: 100 }, () => ({
        severity: "error", message: "\u0000".repeat(4000), path: "\u0001".repeat(1024),
      })),
    });
    const result = await check(scratch);
    if ("refused" in result) throw new Error(result.refused);
    expect(result.diagnostics).toHaveLength(33);
    expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThan(256 * 1024);
  });

  it("limits concurrency and releases the worker on failure or a concurrent change", async () => {
    const { project, worker, check } = setup();
    const inFlight = check(scratch);
    expect(await check(scratch)).toHaveProperty("refused");
    project.create("/other.typ", "other", owner);
    expect(await inFlight).toHaveProperty("refused");
    worker.check.mockRejectedValueOnce(new Error("worker unavailable"));
    expect(await check(scratch)).toHaveProperty("refused");
    expect(worker.dispose).toHaveBeenCalledTimes(2);
  });
});
