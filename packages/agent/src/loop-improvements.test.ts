import { describe, expect, it } from "vitest";
import { createProjectDraft } from "./project-draft.js";
import { ANSWER_CUT_NOTE, runAgent } from "./run-agent.js";
import { formatCheckForModel } from "./tool-registry.js";
import { renderRetrievalRead } from "./context-view.js";
import {
  FakeCompiler,
  FakeModel,
  finalAnswer,
  proposeEdit,
  errorAt,
} from "./testing/fakes.js";

async function finish(options: Parameters<typeof runAgent>[0]) {
  const generator = runAgent(options);
  let next = await generator.next();
  while (!next.done) next = await generator.next();
  return next.value;
}
const compiler = () =>
  new FakeCompiler((source) =>
    source.includes("BROKEN") ? [errorAt("broken", 1, 1)] : [],
  );

/** The first tool result that went back to the model. */
const toolReply = (model: FakeModel) =>
  model.seen[0]!.messages.find((message) => message.role === "tool")!.content;

describe("agent loop corrected contracts", () => {
  it("does not latch a clean result across a later broken edit in the same turn", async () => {
    const result = await finish({
      userRequest: "edit",
      baseSource: "old",
      baseRevision: 0,
      compiler: compiler(),
      model: new FakeModel([
        {
          text: "",
          toolCalls: [
            {
              id: "1",
              name: "propose_edit",
              args: { edits: [{ search: "old", replace: "clean" }] },
            },
            {
              id: "2",
              name: "propose_edit",
              args: { edits: [{ search: "clean", replace: "BROKEN" }] },
            },
          ],
        },
        finalAnswer("unfinished"),
      ]),
    });
    expect(result.outcome).toBe("max_iters_reached");
    expect(result.check?.ok).toBe(false);
    expect(result.editBatches).toHaveLength(2);
  });

  it("allows two individually clean edits and one final completion summary", async () => {
    const model = new FakeModel([
      proposeEdit([{ search: "one", replace: "first" }]),
      proposeEdit([{ search: "two", replace: "second" }]),
      finalAnswer("Completed both requested changes."),
    ]);
    const result = await finish({
      userRequest: "both",
      baseSource: "one two",
      baseRevision: 0,
      compiler: compiler(),
      model,
      requireCompletion: true,
    });
    expect(result.outcome).toBe("compiled_clean");
    expect(result.finalSource).toBe("first second");
    expect(model.seen).toHaveLength(3);
  });

  it("includes file identities and bounded repair hints", () => {
    const text = formatCheckForModel({
      ok: false,
      diagnostics: [
        {
          severity: "error",
          path: "/main.typ",
          message: "error",
          hints: ["Fix main"],
        },
        {
          severity: "error",
          path: "/results.typ",
          message: "error",
          hints: ["Fix results"],
        },
      ],
      pageCount: null,
      durationMs: 0,
    });
    expect(text).toContain('"/main.typ"');
    expect(text).toContain('"/results.typ"');
    expect(text).toContain("hint: Fix results");
  });

  it("retrieves dependency error context without pinning its offsets into main", async () => {
    const scratch = "= Main\nMain text\n\n= End\nUnrelated text\n";
    const error = {
      ...errorAt("dependency failure", 2, 1),
      path: "/results.typ",
    };
    const view = await renderRetrievalRead(
      {},
      {
        scratch,
        activeFilePath: "/main.typ",
        userRequest: "Main",
        maxChars: 20,
        chunkMaxChars: 20,
        lastCheck: {
          ok: false,
          diagnostics: [error],
          pageCount: null,
          durationMs: 0,
        },
        readFile: (path) =>
          path === "/results.typ" ? "= Results\nactual error passage\n" : null,
      },
    );
    expect(view.text).toContain('Dependency error context "/results.typ"');
    expect(view.text).toContain("2| actual error passage");
  });
});

it("stops before another billed turn at a reported token cap", async () => {
  const model = new FakeModel([
    {
      ...proposeEdit([{ search: "old", replace: "new" }]),
      usage: { inputTokens: 600, outputTokens: 400, totalTokens: 1000 },
    },
    finalAnswer("should not run"),
  ]);
  const result = await finish({
    userRequest: "edit",
    baseSource: "old",
    baseRevision: 0,
    compiler: compiler(),
    model,
    requireCompletion: true,
    maxTotalTokens: 1000,
  });
  expect(model.seen).toHaveLength(1);
  expect(result.outcome).toBe("error");
  expect(result.finalSource).toBe("new");
});

it("keeps selected-passage context and edits inside the approved range", async () => {
  const model = new FakeModel([
    { text: "", toolCalls: [{ id: "read", name: "read_document", args: {} }] },
    proposeEdit([{ search: "secret", replace: "changed" }]),
    finalAnswer("cannot edit outside selection"),
  ]);
  const result = await finish({
    userRequest: "selected only",
    baseSource: "secret visible secret",
    baseRevision: 0,
    compiler: compiler(),
    model,
    selection: { from: 7, to: 14 },
  });
  const toolResults = model.seen.flatMap((call) =>
    call.messages
      .filter((message) => message.role === "tool")
      .map((message) => message.content),
  );
  expect(
    toolResults.some(
      (text) => typeof text === "string" && text.includes("1| visible"),
    ),
  ).toBe(true);
  expect(
    toolResults.some(
      (text) => typeof text === "string" && text.includes("secret visible"),
    ),
  ).toBe(false);
  expect(result.finalSource).toBe("secret visible secret");
});

it("edits the selected copy of a repeated word once its context is unique", async () => {
  const model = new FakeModel([
    proposeEdit([{ search: "hello", replace: "bye" }]),
    proposeEdit([{ search: "big hello", replace: "big bye" }]),
    finalAnswer("done"),
  ]);
  const result = await finish({
    userRequest: "change it",
    baseSource: "hello world, big hello",
    baseRevision: 0,
    compiler: compiler(),
    model,
    selection: { from: 13, to: 22 },
    requireCompletion: true,
  });
  const refusal = toolReply(model);
  expect(refusal).toContain("multiple_matches");
  expect(refusal).toContain("from within the selected passage");
  expect(result.finalSource).toBe("hello world, big bye");
});

it("says which edit of a batch failed", async () => {
  const model = new FakeModel([
    proposeEdit([
      { search: "one", replace: "1" },
      { search: "missing\ntext", replace: "2" },
    ]),
    finalAnswer("done"),
  ]);
  await finish({ userRequest: "edit", baseSource: "one two", baseRevision: 0, compiler: compiler(), model });
  const reply = toolReply(model);
  expect(reply).toContain('edit 2 ("missing\\ntext"): no_match');
  expect(reply).not.toContain("edit 1");
});

it("edits project files under any name, and creates files in any script", async () => {
  const draft = createProjectDraft({
    files: [
      { path: "/main.typ", text: "main" },
      { path: "/capitolo-è [1].typ", text: "old" },
    ],
    activePath: "/main.typ",
    allowedPaths: ["/main.typ", "/capitolo-è [1].typ"],
    check: async () => ({ ok: true, diagnostics: [], pageCount: 1, durationMs: 1 }),
  });
  const edit = (search: string) =>
    draft.propose({ ops: [{ kind: "edit", path: "/capitolo-è [1].typ", edits: [{ search, replace: "new" }] }] });
  const create = (path: string) => draft.propose({ ops: [{ kind: "create", path, text: "x" }] });
  expect(await edit("nope")).toMatchObject({
    ok: false,
    error: expect.stringMatching(/^\/capitolo-è \[1\]\.typ: [^]*edit 1 \("nope"\): no_match/),
  });
  expect((await edit("old")).ok).toBe(true);
  expect((await create("/第一章/Part (2).typ")).ok).toBe(true);
  for (const path of ["/../x.typ", "/.galley/x", "/a/.galley/x", "/a\nb.typ", "//x.typ", "/a\\b"])
    expect((await create(path)).ok, path).toBe(false);
});

it("tells a multi-file run how many matches there are, not how many it is shown", async () => {
  const model = new FakeModel([
    { text: "", toolCalls: [{ id: "s", name: "search_project", args: { query: "Needle" } }] },
    finalAnswer("done"),
  ]);
  await finish({
    userRequest: "find", baseSource: "main", baseRevision: 0, compiler: compiler(), model, activeFilePath: "/main.typ",
    projectEditing: {
      files: [
        { path: "/main.typ", text: "main" },
        { path: "/long.typ", text: "a needle\n".repeat(30) },
        { path: "/private.typ", text: "needle" },
      ],
      activePath: "/main.typ",
      allowedPaths: ["/main.typ", "/long.typ"],
      check: async () => ({ ok: true, diagnostics: [], pageCount: 1, durationMs: 1 }),
    },
  });
  expect(toolReply(model)).toMatch(/^Found 30 match\(es\); showing 10 line\(s\):\n\/long\.typ:1: a needle\n[^]*\(results truncated/);
  expect(toolReply(model)).not.toContain("private");
});

it("tells the model and the reader that a reply was cut at the output limit", async () => {
  const cut = { text: "", toolCalls: [{ id: "c", name: "propose_edit" as const, args: '{"edits":[{"sea' }], truncated: true as const };
  const model = new FakeModel([cut, { text: "Half an ans", toolCalls: [], truncated: true }]);
  let text = "";
  const run = runAgent({ userRequest: "edit", baseSource: "old", baseRevision: 0, compiler: compiler(), model });
  let next = await run.next();
  for (; !next.done; next = await run.next())
    if (next.value.type === "assistant_text") text += next.value.text;
  expect(toolReply(model)).toContain("Send fewer or smaller edits");
  expect(text).toBe(`Half an ans\n\n${ANSWER_CUT_NOTE}`);
  expect(next.value.finalSource).toBe("old");
});

it("builds one isolated project proposal for a chapter extraction", async () => {
  const files = [{ path: "/main.typ", text: "= Chapter\nBody" }];
  const compiled: { path: string; text: string }[][] = [];
  const model = new FakeModel([
    {
      text: "",
      toolCalls: [
        {
          id: "project",
          name: "propose_files",
          args: {
            ops: [
              { kind: "create", path: "/chapter.typ", text: "= Chapter\nBody" },
              {
                kind: "edit",
                path: "/main.typ",
                edits: [
                  {
                    search: "= Chapter\nBody",
                    replace: '#include "chapter.typ"',
                  },
                ],
              },
            ],
          },
        },
      ],
    },
    finalAnswer("Extracted the chapter and updated its include."),
  ]);
  const result = await finish({
    userRequest: "extract",
    baseSource: files[0]!.text,
    baseRevision: 0,
    model,
    compiler: compiler(),
    requireCompletion: true,
    projectEditing: {
      files,
      activePath: "/main.typ",
      allowedPaths: ["/main.typ"],
      check: async (candidate) => {
        compiled.push(candidate);
        return { ok: true, diagnostics: [], pageCount: 1, durationMs: 1 };
      },
    },
  });
  expect(result.outcome).toBe("compiled_clean");
  expect(result.projectOps?.map((op) => op.kind).sort()).toEqual([
    "create",
    "edit",
  ]);
  expect(compiled[0]).toHaveLength(2);
  expect(files).toEqual([{ path: "/main.typ", text: "= Chapter\nBody" }]);
});

it.each(["reported-first","estimated-first","estimated-only"])("counts missing usage at the next turn boundary (%s)", async mode=>{
  const step = (id:string, reported:boolean)=>({
    text: reported?"":"e".repeat(mode==="estimated-only"?10500:4000),
    toolCalls:[{id,name:"read_document" as const,args:{}}],
    ...(reported?{usage:{inputTokens:4000,outputTokens:20,totalTokens:4020}}:{}),
  });
  const model=new FakeModel([step("a",mode==="reported-first"),step("b",mode==="estimated-first"),finalAnswer("over cap")]);
  const result=await finish({model,compiler:compiler(),userRequest:"edit",baseSource:"old",baseRevision:0,maxTotalTokens:5000,requireCompletion:true});
  expect(result.outcome).toBe("error");
  expect(model.seen).toHaveLength(2);
});
