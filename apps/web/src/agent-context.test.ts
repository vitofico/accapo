import { describe, expect, it } from "vitest";
import { conversationContext, scopedAgentTools } from "./agent-context.js";
import { buildProjectToolsSeam } from "./agent-project-tools.js";
import {
  historyInventory,
  loadSessions,
  makeMessage,
  purgeConversationText,
  saveSessions,
} from "./components/agent-sessions.js";

describe("explicit AI context and optional history", () => {
  it("excluded notes never enter file reads or searches", () => {
    const seam = buildProjectToolsSeam(() => [
      { fileId: "m", path: "/main.typ", text: "public" },
      { fileId: "n", path: "/notes.typ", text: "excluded phrase" },
    ]);
    const scoped = scopedAgentTools(seam, ["/main.typ"])!;
    expect(scoped.readFile("/notes.typ")).toBeNull();
    expect(scoped.search("excluded phrase").totalMatches).toBe(0);
    expect(scoped.listFiles().map((file) => file.path)).toEqual(["/main.typ"]);
  });
  it("includes only the bounded approved session history", () => {
    const history = conversationContext(
      Array.from({ length: 10 }, (_, n) =>
        makeMessage({ role: "user", text: `message ${n}`, at: n }),
      ),
    );
    expect(history).toHaveLength(6);
    expect(history[0]?.content).toBe("message 4");
    expect(conversationContext([])).toEqual([]);
  });
  it("does not persist private conversations and clears only optional text", () => {
    const data = new Map<string, string>([["audit", "required provenance"]]);
    const store = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
    const state = loadSessions(store, "project");
    state.sessions[0]!.messages.push(
      makeMessage({ role: "user", text: "private text", at: 1 }),
    );
    state.sessions[0]!.ephemeral = true;
    saveSessions(store, "project", state);
    expect(loadSessions(store, "project").sessions[0]!.messages).toEqual([]);
    const purged = purgeConversationText(state, 2);
    expect(historyInventory(purged).messages).toBe(0);
    expect(data.get("audit")).toBe("required provenance");
  });
});

it("selection-scoped project reads never expose the surrounding active file", async () => {
  const { runAgent } = await import("@galley/agent");
  const { FakeModel, FakeCompiler, finalAnswer } =
    await import("../../../packages/agent/src/testing/fakes.js");
  const model = new FakeModel([
    {
      text: "",
      toolCalls: [
        { id: "file", name: "read_file", args: { path: "/main.typ" } },
      ],
    },
    finalAnswer("done"),
  ]);
  const generator = runAgent({
    userRequest: "selected",
    baseSource: "secret visible secret",
    baseRevision: 0,
    compiler: new FakeCompiler(),
    model,
    activeFilePath: "/main.typ",
    selection: { from: 7, to: 14 },
    projectTools: buildProjectToolsSeam(() => [
      { fileId: "m", path: "/main.typ", text: "visible" },
    ]),
  });
  let next = await generator.next();
  while (!next.done) next = await generator.next();
  const text = model.seen
    .at(-1)
    ?.messages.filter((message) => message.role === "tool")
    .map((message) => message.content)
    .join(" ");
  expect(text).toContain("visible");
  expect(text).not.toContain("secret");
});
