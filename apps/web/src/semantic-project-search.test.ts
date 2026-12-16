import { describe, expect, it, vi } from "vitest";
import type { Project, VersionedFile } from "@galley/shared";
import {
  readProjectPassage,
  projectPassageHref,
} from "./project-passage-link.js";
import {
  createSemanticProjectSearch,
  estimatePassages,
  selectedProjects,
  saveSemanticSearchPreference,
  semanticSearchEnabled,
} from "./semantic-project-search.js";

const project = (id: string): Project => ({ id, name: id, ownerId: "owner" });
const file = (text: string, path = "main.typ"): VersionedFile => ({
  path,
  text,
});

interface EmbeddingInput {
  input: string[];
  purpose: "query" | "document";
}

function embeddingFixture() {
  let revision = "original";
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    expect(new Headers(init?.headers).get("x-galley-expected-account")).toBe(
      "owner",
    );
    const { input, purpose } = JSON.parse(String(init?.body)) as EmbeddingInput;
    return Response.json({
      model: "nomic-local",
      revision,
      embeddings: input.map((text) =>
        purpose === "query" || text.includes("whale") ? [1, 0] : [0, 1],
      ),
    });
  });
  const calls = () =>
    request.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)) as EmbeddingInput,
    );
  return {
    request,
    calls,
    changeRevision: () => {
      revision = "new";
    },
  };
}

describe("semantic project search", () => {
  it("counts the chosen local files but embeds only those still eligible after rechecking", async () => {
    const all = ["one", "two", "three", "four", "five"].map(project);
    const chosen = new Set(["two", "four"]);
    const read = async (id: string) => [file(id), file("ignored", "data.csv")];
    const fixture = embeddingFixture();
    const controller = new AbortController();
    expect(await estimatePassages(selectedProjects(all, chosen), controller.signal, read))
      .toEqual({ count: 2, incomplete: false });
    expect(fixture.calls()).toEqual([]);
    // A project became device-only on another browser before submission.
    const eligible = all.filter(item => item.id !== "four");
    const engine = createSemanticProjectSearch("owner", read, fixture.request);
    await engine.search("draft", selectedProjects(eligible, chosen), controller.signal);
    expect(fixture.calls()).toEqual([
      { input: ["draft"], purpose: "query" },
      { input: ["two"], purpose: "document" },
    ]);
  });

  it("stops a multi-batch search when scope changes", async () => {
    const fixture = embeddingFixture();
    const controller = new AbortController();
    const engine = createSemanticProjectSearch(
      "owner",
      async () => Array.from({ length: 40 }, (_, i) => file(String(i))),
      fixture.request,
    );
    await expect(engine.search("draft", [project("one")], controller.signal, progress => {
      if (progress.searchedPassages > 0) controller.abort();
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.calls().filter(call => call.purpose === "document")).toHaveLength(1);
  });

  it("defaults off independently for each signed-in account", () => {
    const prefs = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => prefs.get(key),
      setItem: (key: string, value: string) => prefs.set(key, value),
      removeItem: (key: string) => prefs.delete(key),
    });
    try {
      expect(semanticSearchEnabled("alice")).toBe(false);
      saveSemanticSearchPreference("alice", true);
      expect(semanticSearchEnabled("alice")).toBe(true);
      expect(semanticSearchEnabled("bob")).toBe(false);
      saveSemanticSearchPreference("alice", false);
      expect(semanticSearchEnabled("alice")).toBe(false);
      expect(prefs.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ranks distinct passage meanings, ignores reserved files and refreshes changed text and routes", async () => {
    let secondTitle = "The whale hunts squid.";
    const fixture = embeddingFixture();
    const engine = createSemanticProjectSearch(
      "owner",
      async (id) => {
        if (id === "garden") {
          return [
            file("The garden needs water."),
            file("Secret agent instructions", ".galley/instructions.md"),
            file("Raw data", "analysis.csv"),
          ];
        }
        if (id === "missing") return null;
        return [file(secondTitle, "nested/notes & sources.md")];
      },
      fixture.request,
    );
    const projects = [project("garden"), project("ocean"), project("missing")];
    const signal = new AbortController().signal;
    expect(fixture.request).not.toHaveBeenCalled();
    const first = await engine.search("marine mammal", projects, signal);
    expect(first).toMatchObject({
      searchedProjects: 2,
      incomplete: true,
      passages: [
        { projectId: "ocean", path: "nested/notes & sources.md", offset: 0 },
        { projectId: "garden", path: "main.typ", offset: 0 },
      ],
    });
    expect(fixture.calls()).toEqual([
      { input: ["marine mammal"], purpose: "query" },
      {
        input: ["The garden needs water.", "The whale hunts squid."],
        purpose: "document",
      },
    ]);

    await engine.search("large animals under water", projects, signal);
    expect(fixture.calls().at(-1)?.purpose).toBe("query");

    secondTitle = "The whale hunts fish.";
    await engine.search("marine mammal", projects, signal);
    expect(fixture.calls().at(-1)).toEqual({
      input: [secondTitle],
      purpose: "document",
    });

    fixture.changeRevision();
    await engine.search("marine mammal", projects, signal);
    expect(fixture.calls().at(-1)).toEqual({
      input: ["The garden needs water.", secondTitle],
      purpose: "document",
    });

    const match = first.passages[0]!;
    const link = projectPassageHref(match.projectId, match.path, match.offset);
    expect(link).toMatch(/\/p\/ocean#/);
    expect(readProjectPassage(link.slice(link.indexOf("#")))).toEqual({
      path: "/nested/notes & sources.md",
      offset: 0,
    });
  });

  it("streams projects and long text in bounded batches through the end", async () => {
    const fixture = embeddingFixture();
    const projects = Array.from({ length: 42 }, (_, index) =>
      project("draft-" + index),
    );
    const end = "The whale is at the end of the document.";
    const padding = "A paragraph about a mountain. ".repeat(1200);
    const engine = createSemanticProjectSearch(
      "owner",
      async (id) => {
        if (id === "draft-41") return [file(padding + end)];
        return Array.from({ length: 6 }, (_, index) =>
          file(id + "-" + index, index + ".typ"),
        );
      },
      fixture.request,
    );
    const progress = vi.fn();
    const result = await engine.search(
      "ocean",
      projects,
      new AbortController().signal,
      progress,
    );
    expect(result.searchedProjects).toBe(42);
    expect(result.passages[0]).toMatchObject({
      projectId: "draft-41",
      text: expect.stringContaining(end),
    });
    expect(progress).toHaveBeenLastCalledWith({
      checkedProjects: 42,
      totalProjects: 42,
      searchedPassages: expect.any(Number),
    });
    for (const { input } of fixture.calls()) {
      expect(input.length).toBeLessThanOrEqual(16);
      expect(input.every((value) => value.length <= 1_200)).toBe(true);
    }
  });

  it("uploads no query when none of the project text is readable", async () => {
    const fixture = embeddingFixture();
    const engine = createSemanticProjectSearch(
      "owner",
      async () => null,
      fixture.request,
    );
    expect(
      await engine.search(
        "phrase",
        [project("missing")],
        new AbortController().signal,
      ),
    ).toEqual({ passages: [], searchedProjects: 0, incomplete: true });
    expect(fixture.request).not.toHaveBeenCalled();
  });

  it("stops subsequent sends when a search is canceled", async () => {
    const controller = new AbortController();
    const fixture = embeddingFixture();
    const engine = createSemanticProjectSearch(
      "owner",
      async () => [file("Draft text")],
      fixture.request,
    );
    await expect(
      engine.search("phrase", [project("draft")], controller.signal, () =>
        controller.abort(),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fixture.request).not.toHaveBeenCalled();
  });
});
