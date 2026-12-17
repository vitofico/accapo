import { createLocalServer } from "./local-server.js";
import { afterEach, expect, it, vi } from "vitest";
import { unwrapClient } from "./test-contract.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CollabProject,
  getPendingFileProposals,
  getPendingProposals,
  resolveProposal,
} from "@galley/collab";
import {
  ROOM_PROJECT_ID,
  type KernelTools,
} from "./server.js";
import { createToolSurface } from "./surface.js";
import { registerHostedTools } from "./hosted/tools.js";
import { buildBrowserCompiler } from "./control-tools.js";

const human = { kind: "human", userId: "test" } as const;
const path = "/main.typ";
const edit = (replace: string) => ({
  kind: "edit",
  path,
  edits: [{ search: "Title", replace }],
});
const pass = { ok: true, pageCount: 1, durationMs: 2, diagnostics: [] };
const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
});

async function setup(
  tools: Omit<KernelTools, "surface">,
  hosted: boolean | "auto" = false,
  changeWhileSigning = false,
) {
  const project = new CollabProject();
  project.create(path, "Title", human);
  const surface = createToolSurface(
    project,
    path,
    {
      kind: "agent",
      runId: "test",
    },
    changeWhileSigning
      ? async () => {
          await Promise.resolve();
          project.create("/changed.typ", "Other", human);
          return "AAAA";
        }
      : undefined,
  );
  const server = hosted
    ? new McpServer({ name: "test", version: "0" })
    : createLocalServer({mode:"room",  ...tools, surface });
  if (hosted)
    registerHostedTools(server, {
      listProjects: async () => [
        {
          projectId: ROOM_PROJECT_ID,
          roomId: "room",
          reviewMode: hosted === "auto" ? "auto" : "ask",
          connectedAtMs: 0,
        },
      ],
      withProject: async (_, run) => run(project),
      ...(hosted === "auto" && {
        auto: {
          tokenId: "test",
          serialize: (_, run) => run(),
          stillAuthorized: async () => {
            project.create("/concurrent.typ", "other", human);
            return true;
          },
          checkpoints: { save: async () => "checkpoint" },
          activity: { read: async () => [], append: async () => {} },
        },
      }),
      ...(tools.compileService && { compileService: tools.compileService }),
    });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = unwrapClient(new Client({ name: "test", version: "0" }));
  clients.push(client);
  await Promise.all([client.connect(a), server.connect(b)]);
  const call = async (
    args: Record<string, unknown>,
    name = "preview_changes",
  ) => {
    const r = await client.callTool({
      name,
      arguments: { project: ROOM_PROJECT_ID, ...args },
    });
    expect(r.isError).toBeFalsy();
    return JSON.parse((r.content as { text: string }[])[0]!.text);
  };
  return { call, project };
}

it.each([false, true])(
  "corrects a real Typst error without publishing intermediate drafts (hosted %s)",
  async (hosted) => {
    // The test drives the same engine as the service without opening a network listener.
    const enginePath = "../../compile/src/engine.js";
    const { createNodeEngine } = await import(enginePath);
    const engine = await createNodeEngine();
    const { call, project } = await setup({ compileService: engine }, hosted);
    const revision = project.revision();
    const broken = await call({ ops: [edit("#let x =")] });
    expect(broken).toMatchObject({
      ok: false,
      target: "scratch",
      status: "checked",
    });
    expect(broken.diagnostics.length).toBeGreaterThan(0);
    expect(broken.previewId).toBeUndefined();
    const fixed = edit("= Corrected");
    const { previewId } = await call({ ops: [fixed] });
    expect(previewId).toMatch(/^[a-f0-9]{64}$/);
    expect(project.revision()).toBe(revision);
    expect(
      (
        await call(
          { request: "change", previewId, ops: [{ kind: "edit", path, edits: edit("Other").edits }] },
          "propose_changes",
        )
      ).status,
    ).toBe("stale_preview");
    expect(getPendingProposals(project)).toHaveLength(0);
    const { proposalId } = await call(
      { request: "change", previewId, ops: [{ kind: "edit", path, edits: fixed.edits }] },
      "propose_changes",
    );
    expect(await call({ proposalId })).toMatchObject({ ok: true, previewId });
    expect(getPendingProposals(project)).toHaveLength(1);
    expect(project.snapshot().files[0]?.text).toBe("Title");
    resolveProposal(project, proposalId, "rejected", human);
    expect((await call({ proposalId })).status).toBe("not_pending");
  },
  60000,
);

it.each([false, true])(
  "checks a multi-file plan and refuses a changed base (hosted %s)",
  async (hosted) => {
    const check = vi.fn(async (_input: unknown) => pass);
    const { call, project } = await setup(
      { compileService: { check } },
      hosted,
    );
    const ops = [
      { kind: "rename", path, newPath: "/book.typ" },
      { kind: "create", path: "/a.typ", text: "A" },
    ];
    const { previewId } = await call({ ops });
    expect(check).toHaveBeenCalledWith({
      kind: "project",
      main: "/book.typ",
      files: [
        { path: "/book.typ", text: "Title" },
        { path: "/a.typ", text: "A" },
      ],
    });
    const request = "Move and add";
    project.create("/other.typ", "new", human);
    expect(
      (await call({ ops, request, previewId }, "propose_changes")).status,
    ).toBe("stale_preview");
    expect(getPendingFileProposals(project)).toHaveLength(0);
    const fresh = await call({ ops });
    const { proposalId } = await call(
      { ops, request, previewId: fresh.previewId },
      "propose_changes",
    );
    expect(await call({ proposalId })).toMatchObject({
      ok: true,
      previewId: fresh.previewId,
    });
    expect(getPendingFileProposals(project)).toHaveLength(1);
  },
);

it("refuses conflicting plans before compiling and discards results during edits", async () => {
  const check = vi.fn(async () => {
    project.create("/other.typ", "change", human);
    return pass;
  });
  const { call, project } = await setup({ compileService: { check } });
  const ops = [edit("good")];
  expect((await call({})).status).toBe("invalid_request");
  expect((await call({ ops, proposalId: "x" })).status).toBe("invalid_request");
  expect((await call({ ops: [{ kind: "delete", path }] })).status).toBe(
    "conflict",
  );
  await call({ ops: [...ops, ...ops] });
  expect(check).not.toHaveBeenCalled();
  expect((await call({ ops })).status).toBe("stale_preview");
});

it("never substitutes a browser live build and bounds control messages", async () => {
  const rpc = vi.fn(async () => ({ ok: true as const, result: pass }));
  const { call } = await setup({
    compileBrowser: buildBrowserCompiler({ rpc, projectId: "p" }),
  });
  const ops = [edit("good")];
  expect((await call({ ops })).status).toBe("stale_preview");
  expect(rpc).toHaveBeenCalledWith(
    "compile",
    { projectId: "p", scratch: { ops } },
    30000,
  );
  expect((await call({ ops: [edit("x".repeat(16500))] })).status).toBe(
    "too_large",
  );
  expect(rpc).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  "routes one edit to single-file review by default and honors explicit file-set review (hosted %s)",
  async (hosted) => {
    const { call, project } = await setup(
      { compileService: { check: async () => pass } },
      hosted,
    );
    const ops = [edit("New")];
    const { previewId } = await call({ ops });
    const args = { ops, previewId, request: "change" };
    const single = await call(args, "propose_changes");
    const files = await call({ ...args, mailbox: "files" }, "propose_changes");
    expect(single.filePath).toBe(path);
    expect(files.ops).toEqual([{ kind: "edit", path }]);
    expect(getPendingProposals(project).map((p) => p.id)).toEqual([single.proposalId]);
    expect(getPendingFileProposals(project).map((p) => p.id)).toEqual([files.proposalId]);
    expect(project.snapshot().files[0]?.text).toBe("Title");
  },
);

it.each(["single", "files"])(
  "guards the %s mailbox through asynchronous signing",
  async (name) => {
    const { call, project } = await setup(
      { compileService: { check: async () => pass } },
      false,
      true,
    );
    const op = edit("New");
    const ops = [op];
    const { previewId } = await call({ ops });
    expect(previewId).toBeTruthy();
    const args = name === "single" ? { ops } : { ops, mailbox: "files" };
    expect(
      (await call({ ...args, previewId, request: "change" }, "propose_changes")).status,
    ).toBe("stale_preview");
    expect(getPendingProposals(project)).toHaveLength(0);
    expect(getPendingFileProposals(project)).toHaveLength(0);
  },
);

it("matches browser and kernel fingerprints through the compile RPC", async () => {
  const helper = "../../web/src/paired-scratch.js";
  const { checkPairedScratch } = await import(helper);
  const check = vi.fn(async () => pass);
  const dispose = vi.fn();
  const compileBrowser = buildBrowserCompiler({
    projectId: "p",
    rpc: async (_, params) => {
      const result = await checkPairedScratch(
        project,
        params["scratch"],
        async () => undefined,
        async () => ({ check, dispose }),
      );
      return { ok: true, result };
    },
  });
  const { call, project } = await setup({ compileBrowser });
  const ops = [edit("New"), { kind: "create", path: "/a.typ", text: "A" }];
  expect(await call({ ops })).toMatchObject({
    source: "browser",
    ok: true,
    previewId: expect.any(String),
  });
  expect(dispose).toHaveBeenCalledOnce();
  expect(project.snapshot().files).toHaveLength(1);
});

it.each([false, true])(
  "refuses missing assets before invoking a compiler (hosted %s)",
  async (hosted) => {
    const check = vi.fn(async () => pass);
    const { call, project } = await setup(
      { compileService: { check } },
      hosted,
    );
    project.createBinary(
      "/photo.png",
      { type: "binary", mime: "image/png", size: 5, hash: "a".repeat(64) },
      human,
    );
    expect(await call({ ops: [edit("New")] })).toMatchObject({
      status: "incomplete_inputs",
      missing: [{ path: "/photo.png" }],
    });
    expect(check).not.toHaveBeenCalled();
  },
);

it("hosted Auto refuses changes during its initial consent check", async () => {
  const { project, call } = await setup(
    { compileService: { check: async () => pass } },
    "auto",
  );
  const ops = [edit("auto")];
  const { previewId } = await call({ ops });
  expect(previewId).toBeTruthy();
  const result = await call(
    { ops, mailbox: "files", request: "change", previewId },
    "propose_changes",
  );
  expect(result.status).toBe("conflict");
  expect(project.snapshot().files.find((f) => f.path === path)?.text).toBe(
    "Title",
  );
  expect(getPendingFileProposals(project)).toHaveLength(0);
});
