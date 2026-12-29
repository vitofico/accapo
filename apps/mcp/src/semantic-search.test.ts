import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { CollabProject } from "@galley/collab";
import { errorResult } from "./read-tools.js";
import { registerSemanticSearch } from "./semantic-search.js";
import { createToolSurface, type ReadLimitOverrides } from "./surface.js";

async function setup(files: Record<string, string>, readLimits: ReadLimitOverrides = {}, images = 0) {
  const project = new CollabProject();
  for (let i = 0; i < images; i++)
    project.createBinary(`/a${i}.png`,
      { type: "binary", hash: "a".repeat(64), size: 1, mime: "image/png" }, { kind: "human", userId: "owner" });
  for (const [path, text] of Object.entries(files))
    project.create(path, text, { kind: "human", userId: "owner" });
  const surface = createToolSurface(project, "/main.typ", { kind: "agent", runId: "test" }, undefined, { readLimits });
  const server = new McpServer({ name: "test", version: "1" });
  registerSemanticSearch(server, async (tool, id, run) => {
    if (tool !== "semantic_search" || id !== "approved") return errorResult("denied");
    return run({ surface, liveness: () => ({ browserAttached: true }) });
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = (query: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name: "semantic_search", arguments: { project: "approved", query, ...args } });
  return {
    call,
    async search(query: string, args?: Record<string, unknown>) {
      const result = await call(query, args);
      expect(result.isError).toBeFalsy();
      return JSON.parse((result.content as { text: string }[])[0]!.text);
    },
  };
}

describe("semantic_search", () => {
  it("preserves dense reference rankings and rounded scores across a full window", async () => {
    const passages = Array.from({ length: 48 }, (_, i) =>
      `energy ${i % 4 ? "" : "storage "}topic${i % 11} group${i % 5} case${i}`,
    );
    const { search } = await setup({ "/a.typ": passages.join("\n\n") });
    const result = await search("storage topic1");
    expect(result.passagesScanned).toBe(48);
    expect(result.matches).toMatchObject([
      { text: passages[12] + "\n\n", score: 0.50897 },
      { text: passages[45] + "\n\n", score: 0.42298 },
      { text: passages[34] + "\n\n", score: 0.42162 },
      { text: passages[1] + "\n\n", score: 0.40109 },
      { text: passages[23] + "\n\n", score: 0.39299 },
    ]);
  });

  it("retrieves a related passage without literal overlap from local associations", async () => {
    const { search } = await setup({
      "/battery.typ": "battery voltage charging lithium",
      "/car.md": "electric vehicle charging voltage lithium",
      "/other.txt": "biology plants vegetables",
    });
    const result = await search("battery");
    expect(result.matches.map((p: { path: string }) => p.path)).toEqual(["/battery.typ", "/car.md"]);
    expect(result.matches[1].text).not.toContain("battery");
    expect(result).toMatchObject({
      method: "project_lsa_tfidf", passagesScanned: 3, incomplete: false, liveness: { browserAttached: true },
    });
    expect((await search("astronomy")).matches).toEqual([]);
    expect(await search("battery", { limit: 1 })).toMatchObject({ moreMatchesInWindow: true });
  });

  it("uses Unicode words, preserves source offsets and isolates authorized file types", async () => {
    const first = "Città trasporti treno binario\n\n";
    const second = "ferrovia trasporti treno binario";
    const { search, call } = await setup({
      "/manoscritto.typ": first + second,
      "/.hidden/note.md": "città",
      "/data.csv": "città",
    });
    const result = await search("CITTA\u0300");
    expect(result.matches).toMatchObject([
      { start: 0, text: first }, { start: first.length, text: second },
    ]);
    expect((await call("città", { project: "other" })).isError).toBe(true);
    for (const args of [{ limit: 9 }, { cursor: "1:-1" }, { query: " " }])
      expect((await call("città", args)).isError).toBe(true);
  });

  it.each([1_200, 57_600])("keeps a word spanning offset %i searchable", async (boundary) => {
    const prefix = "x ".repeat((boundary - 4) / 2);
    const { search } = await setup({ "/a.typ": prefix + "battery" });
    const first = await search("battery");
    const result = first.nextCursor ? await search("battery", { cursor: first.nextCursor }) : first;
    expect(result.matches).toMatchObject([{ start: prefix.length, text: "battery" }]);
  });

  it("continues long documents without losing astral characters or the following file", async () => {
    const source = "x".repeat(57599) + "📖 ending";
    const { search } = await setup({ "/a.typ": source, "/b.md": "ending" }, { maxListEntries: 1 });
    const page = await search("ending");
    expect(page).toMatchObject({ incomplete: true, passagesScanned: 48, matches: [] });
    const next = await search("ending", { cursor: page.nextCursor });
    expect(next.matches).toMatchObject([{ path: "/a.typ", start: 57599, text: "📖 ending" }]);
    const last = await search("ending", { cursor: next.nextCursor });
    expect(last).toMatchObject({ incomplete: false, matches: [{ path: "/b.md", start: 0 }] });
    expect(last.nextCursor).toBeUndefined();
  });

  it("does not spend the file window on images", async () => {
    const { search } = await setup({ "/text.typ": "battery" }, {}, 80);
    const result = await search("battery");
    expect(result).toMatchObject({ incomplete: false, matches: [{ path: "/text.typ" }] });
    expect(result.nextCursor).toBeUndefined();
  });

  it("still stops after 64 files that were read", async () => {
    const files = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`/${String(i).padStart(2, "0")}.md`, i === 64 ? "battery" : " "]));
    const { search } = await setup(files);
    const first = await search("battery");
    expect(first).toMatchObject({ matches: [], nextCursor: "64:0" });
    expect((await search("battery", { cursor: first.nextCursor })).matches).toMatchObject([{ path: "/64.md" }]);
  });

  it("honors configured byte caps before ranking and keeps zero-document windows honest", async () => {
    const { search } = await setup({ "/a.txt": "éé" }, { maxFileBytes: 3 });
    expect(await search("éé")).toMatchObject({ matches: [], incomplete: true, skipped: 1 });
  });
});
