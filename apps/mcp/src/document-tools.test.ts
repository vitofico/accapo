import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CollabProject,
  publishFileProposal,
  publishProposal,
  resolveProposal,
} from "@galley/collab";
import { afterEach, expect, it } from "vitest";
import { registerDocumentTools } from "./document-tools.js";
import { createToolSurface, type ReadLimitOverrides } from "./surface.js";
import { errorResult } from "./read-tools.js";

const owner = { kind: "human", userId: "owner" } as const;
const dispose: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of dispose.splice(0)) await close();
});

async function fixture(
  sources: Record<string, string>,
  readLimits: ReadLimitOverrides = {},
  skipBibliography = false,
) {
  const project = new CollabProject();
  project.seedIfPristine(
    Object.entries(sources).map(([path, text]) => ({ path, text })),
    "/main.typ",
    owner,
  );
  const surface = createToolSurface(project, "/main.typ", owner, undefined, {
    readLimits,
  });
  const server = new McpServer({ name: "test", version: "1" });
  registerDocumentTools(
    server,
    async (_, id, run) =>
      id === "p"
        ? run({ surface, liveness: () => ({ browserAttached: true }) })
        : errorResult("no access"),
    { skipBibliography },
  );
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  dispose.push(async () => {
    await client.close();
    project.destroy();
  });
  const call = async (args = {}, name = "check_document") => {
    const response = await client.callTool({
      name,
      arguments: { project: "p", ...args },
    });
    const [{ text }] = response.content as [{ text: string }];
    return response.isError ? { error: text } : JSON.parse(text);
  };
  return { project, client, call };
}

it("checks editorial markers, writing constraints and references across live files without reading reserved records", async () => {
  const { project, call } = await fixture({
    "/main.typ":
      '= Summary\nSee @found @paper @absent\n#import "@preview/plot:0.1.0"',
    "/part.typ": "= Detail <found>\nTODO",
    "/a.bib": "@article{paper, title={My paper},year={2025}}",
    "/.galley/private.typ": "FIXME <absent>",
  });
  const revision = project.revision();
  const report = await call({
    goals: {
      requiredSections: ["Summary", "Methods"],
      forbiddenWords: ["See"],
      minWords: 10,
    },
  });
  expect(report).toMatchObject({
    target: "live_source",
    mainFile: "/main.typ",
    mainWords: 2,
    incomplete: false,
    truncated: false,
    editorialMarkers: [{ path: "/part.typ", line: 2, marker: "TODO" }],
    unresolvedReferences: [
      { path: "/main.typ", line: 2, message: "unknown reference @absent" },
    ],
    violations: [
      { kind: "min-words" },
      { kind: "missing-section", section: "Methods" },
      { kind: "forbidden-word" },
    ],
    liveness: { browserAttached: true },
  });
  expect(project.revision()).toBe(revision);
});

it("reports incomplete scans without guessing references, caps findings and refuses unsupported goals", async () => {
  const { call } = await fixture(
    { "/main.typ": "TODO ".repeat(30) + "@other", "/z.typ": "<other>" },
    { maxListEntries: 1 },
  );
  const report = await call();
  expect(report).toMatchObject({
    truncated: true,
    incomplete: true,
    reasons: ["incomplete_file_list"],
    unresolvedReferences: null,
  });
  expect(report.editorialMarkers).toHaveLength(20);
  expect(await call({ goals: { maxWords: 1, minWords: 2 } })).toHaveProperty(
    "error",
  );
});

it("lists globally deduplicated and uniquely keyed BibTeX entries, excluding reserved, YAML and unreadable sources", async () => {
  const { call } = await fixture(
    {
      "/main.typ": "ok",
      "/a.bib": "@book{a,title={Title A},year={2000}}",
      "/b.bib":
        "@article{b,title={Title A},year={2000}}\n@book{a,title={Title C},year={2001}}",
      "/.galley/private.bib": "@article{secret,title={Secret}}",
      "/z.bib": "x".repeat(200),
      "/x.yml": "ignore",
    },
    { maxFileBytes: 100 },
  );
  const report = await call({}, "list_bibliography");
  expect(report).toMatchObject({
    bibliographyFiles: 2,
    parsedEntries: 2,
    truncated: true,
    reasons: ["unreadable_file"],
  });
  expect(report.entries[0]).toMatch(/^a .*Title A/);
  expect(report.entries[1]).toMatch(/^ab .*Title C/);
});

it("compares pending single and multiple text edits without changing their state or compiling", async () => {
  const { call, project } = await fixture({ "/main.typ": "must 10 @old" });
  const diff = {
    baseText: "must 10 @old",
    proposedText: "may 20 @new",
    blocks: [],
  };
  const single = await publishProposal(
    project,
    { filePath: "/main.typ", request: "edit", ...diff },
    owner,
  );
  const multi = await publishFileProposal(
    project,
    { request: "edits", ops: [{ kind: "edit", path: "/main.typ", ...diff }] },
    owner,
  );
  const revision = project.revision();
  for (const proposalId of [single, multi]) {
    const report = await call({ proposalId });
    expect(report).toMatchObject({
      target: "pending_edit_diff",
      proposalId,
      skipped: 0,
      truncated: false,
    });
    expect(report.changes).toHaveLength(3);
    expect(report.changes[0]).toMatchObject({
      path: "/main.typ",
      removed: ["10"],
      added: ["20"],
    });
  }
  expect(project.revision()).toBe(revision);
  resolveProposal(project, single, "rejected", owner);
  expect(await call({ proposalId: single })).toHaveProperty("error");
  expect(await call({ proposalId: "unknown" })).toHaveProperty("error");
  expect(
    await call({ proposalId: multi, goals: { maxWords: 5 } }),
  ).toHaveProperty("error");
});

it("honors the project gate and leaves paired bibliography registration to the browser bridge", async () => {
  const { client, call } = await fixture({ "/main.typ": "ok" }, {}, true);
  expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
    "check_document",
  ]);
  expect(await call({ project: "other" })).toEqual({ error: "no access" });
});

it("reports omitted or clipped findings at the bibliography and lexical check limits", async () => {
  const sources: Record<string, string> = {
    "/main.typ": "@missing ".repeat(30),
  };
  const initial = await fixture(sources);
  const lint = await initial.call();
  expect(lint.unresolvedReferences).toHaveLength(20);
  expect(lint.truncated).toBe(true);
  for (let i = 0; i < 21; i++)
    sources[`/library-${i}.bib`] = `@book{key${i},title={Title ${i}}}`;
  const { call } = await fixture(sources);
  expect(await call({}, "list_bibliography")).toMatchObject({
    truncated: true,
    bibliographyFiles: 20,
    reasons: ["bibliography_limit"],
  });
  expect(await call()).toMatchObject({
    incomplete: true,
    unresolvedReferences: null,
    reasons: ["bibliography_limit"],
  });
});

it("respects reduced file limits in stored diff analysis and never echoes non-edit content", async () => {
  const { project, call } = await fixture(
    { "/main.typ": "body" },
    { maxFileBytes: 8 },
  );
  const proposalId = await publishFileProposal(
    project,
    {
      request: "edits",
      ops: [
        {
          kind: "edit",
          path: "/main.typ",
          baseText: "body",
          proposedText: "must deliver 2027",
          blocks: [],
        },
        {
          kind: "create",
          path: "/new.typ",
          baseText: "",
          proposedText: "secret",
          blocks: [],
        },
      ],
    },
    owner,
  );
  expect(await call({ proposalId })).toMatchObject({
    skipped: 2,
    changes: [],
    incomplete: true,
  });
});

it("resolves literal citation keys before display deduplication and suffix assignment", async () => {
  const { call } = await fixture({
    "/main.typ": "See @a @b @ab",
    "/a.bib": "@book{a,title={Title A},year={2000}}",
    "/b.bib":
      "@article{b,title={Title A},year={2000}}\n@book{a,title={Title C},year={2001}}",
  });
  const report = await call();
  expect(report.unresolvedReferences).toEqual([
    { path: "/main.typ", line: 1, message: "unknown reference @ab" },
  ]);
});

it("checks manuscript and citations before a large supporting file consumes the budget", async () => {
  const { call } = await fixture({
    "/a.csv": "x".repeat(1024 * 1024 - 1),
    "/main.typ": "TODO @c @d @missing",
    "/refs.bib": "@article{c,title={Title}}",
    "/section.typ": "Section <d>",
  });
  expect(await call()).toMatchObject({
    incomplete: true,
    reasons: ["scan_limit"],
    mainWords: 1,
    editorialMarkers: [{ path: "/main.typ", marker: "TODO" }],
    unresolvedReferences: [{ message: "unknown reference @missing" }],
  });
});

it("checks a main file beyond the first page without claiming complete coverage", async () => {
  const { call } = await fixture(
    { "/a.csv": "1", "/main.typ": "TODO text" },
    { maxListEntries: 1 },
  );
  expect(await call()).toMatchObject({
    mainWords: 2,
    incomplete: true,
    unresolvedReferences: null,
  });
});

it.each(["-", "−", "+"])(
  "flags attached numeric signs (%s) in pending edits",
  async (sign) => {
    const { project, call } = await fixture({ "/main.typ": "10 kg" });
    const proposalId = await publishProposal(
      project,
      {
        filePath: "/main.typ",
        request: "edit",
        baseText: "10 kg",
        proposedText: sign + "10 kg",
        blocks: [],
      },
      owner,
    );
    expect((await call({ proposalId })).changes).toMatchObject([
      { removed: ["10 kg"], added: [sign + "10 kg"] },
    ]);
  },
);
