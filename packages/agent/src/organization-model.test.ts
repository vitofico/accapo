import { describe, expect, it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import {
  InvalidOrganizationPlanError,
  organizationContext,
  suggestOrganization,
} from "./organization-model.js";
import { FakeModel } from "./testing/fakes.js";

const source =
  "= Intro\r\n" + "a".repeat(220) + "\n== Subsection\n= Methods\nPRIVATE BODY";
const project: ProjectInput = {
  kind: "project",
  main: "/report.typ",
  files: [
    { path: "/report.typ", text: source },
    { path: "/notes.csv", text: "PRIVATE DATA" },
    { path: "/.galley/preferences.typ", text: "= PRIVATE SETTINGS" },
  ],
  binaryFiles: [
    { path: "/x.png", bytes: new Uint8Array([9, 8, 7]) },
    { path: "/.galley/history", bytes: new Uint8Array([1]) },
  ],
};
const move = { from: "/x.png", to: "/figures/x.png" };
const section = {
  from: project.main,
  heading: "= Methods",
  to: "/sections/methods.typ",
};
const plan = { moves: [move], sections: [section] };
const empty = { moves: [], sections: [] };
const context = () => organizationContext(project);
const respond = (reply: unknown) =>
  new FakeModel([
    {
      text: typeof reply === "string" ? reply : JSON.stringify(reply),
      toolCalls: [],
    },
  ]);

describe("organization inventory", () => {
  it("limits excerpts to Typst and discloses only visible asset paths", () => {
    expect(JSON.parse(context())).toEqual({
      main: project.main,
      files: [
        {
          path: project.main,
          characters: source.length,
          headings: ["= Intro", "= Methods"],
          excerpt: source.slice(0, 200),
        },
        { path: "/notes.csv", characters: 12 },
      ],
      binaryPaths: ["/x.png"],
    });
  });

  it("includes only the opted-in folder, naming and length preferences", () => {
    const conventions = {
      sections: "/chapters",
      figures: "/illustrations",
      references: "/references",
      naming: "snake" as const,
      sectionLines: 60,
    };
    const settings = {
      ...conventions,
      instructions: "private",
      preset: "custom",
    };
    const inventory = JSON.parse(context());
    inventory.files[0].headings = [];
    expect(JSON.parse(organizationContext(project, settings))).toEqual({
      ...inventory,
      conventions,
    });
    const text = "= Short\nA\n= Long\n" + "A\n".repeat(59);
    const input = { ...project, files: [{ path: project.main, text }] };
    expect(
      JSON.parse(organizationContext(input, settings)).files[0].headings,
    ).toEqual(["= Long"]);
  });

  it("rejects reserved mains and oversized inventories without omitting paths", () => {
    expect(() =>
      organizationContext({ ...project, main: "/.galley/preferences.typ" }),
    ).toThrow(/visible main/);
    expect(() =>
      organizationContext({
        ...project,
        binaryFiles: [
          { path: "/" + "x".repeat(48_000), bytes: new Uint8Array() },
        ],
      }),
    ).toThrow(/48,000/);
  });
});

describe("suggestOrganization", () => {
  it("sends the exact approved inventory once and requests no tools", async () => {
    const model = respond(plan);
    const signal = new AbortController().signal;
    await expect(
      suggestOrganization(
        model,
        context(),
        "structured",
        "stale preference",
        signal,
      ),
    ).resolves.toEqual(plan);
    expect(model.seen).toHaveLength(1);
    expect(model.seen[0]).toMatchObject({
      messages: [{ role: "user", content: context() }],
      tools: [],
    });
    expect(model.seen[0]?.signal).toBe(signal);
  });

  it("supports custom instructions and an explicit no-change result", async () => {
    const model = respond("```json\n" + JSON.stringify(empty) + "\n```");
    const preferences = "Keep the introduction inline";
    await expect(
      suggestOrganization(
        model,
        context(),
        "custom",
        preferences,
        new AbortController().signal,
      ),
    ).resolves.toEqual(empty);
    expect(model.seen[0]?.messages[0]?.content).toContain(preferences);
    expect(model.seen[0]?.messages[0]?.content).toContain(context());
  });

  it("rejects invalid custom instructions and pre-cancelled runs before sending", async () => {
    const model = respond(plan);
    const controller = new AbortController();
    for (const instructions of ["   ", "a".repeat(2001)]) {
      await expect(
        suggestOrganization(
          model,
          context(),
          "custom",
          instructions,
          controller.signal,
        ),
      ).rejects.toThrow(/preferences/);
    }
    controller.abort();
    await expect(
      suggestOrganization(model, context(), "book", "", controller.signal),
    ).rejects.toThrow();
    expect(model.seen).toHaveLength(0);
  });

  it("never displays raw provider failures", async () => {
    const model = respond(plan);
    model.step = async () => {
      throw new Error("Sensitive provider response");
    };
    await expect(
      suggestOrganization(
        model,
        context(),
        "book",
        "",
        new AbortController().signal,
      ),
    ).rejects.toThrow(
      /^The model request failed. Check your AI settings and try again\.$/,
    );
  });

  it("drops a response arriving after cancellation", async () => {
    const controller = new AbortController();
    const result = suggestOrganization(
      respond(plan),
      context(),
      "book",
      "",
      controller.signal,
    );
    controller.abort();
    await expect(result).rejects.toThrow();
  });

  it("rejects extractions in minimal mode and unexpected tool calls", async () => {
    const signal = new AbortController().signal;
    await expect(
      suggestOrganization(respond(plan), context(), "minimal", "", signal),
    ).rejects.toThrow(/Minimal mode/);
    const model = new FakeModel([
      {
        text: JSON.stringify(plan),
        toolCalls: [{ id: "1", name: "read_file", args: {} }],
      },
    ]);
    await expect(
      suggestOrganization(model, context(), "book", "", signal),
    ).rejects.toThrow(/requested a tool/);
  });

  function academic(reply: unknown, inventory = context()) {
    return suggestOrganization(
      respond(reply),
      inventory,
      "academic",
      "",
      new AbortController().signal,
    );
  }

  it("accepts one fenced plan with incidental prose and restores exact paths and headings", async () => {
    const reply = {
      moves: [{ from: "x.png", to: "./figures/x.png" }],
      sections: [
        {
          from: "./report.typ",
          heading: "Methods",
          to: "sections/methods.typ",
        },
      ],
    };
    const wrapped =
      "Here is the plan.\r\n```JSON\r\n" +
      JSON.stringify(reply) +
      "\r\n```\nReview before applying.";
    await expect(academic(wrapped)).resolves.toEqual(plan);
  });

  it("only restores a missing marker for a unique offered title, preserving exact source syntax", async () => {
    const heading = '=   Résumé: "Findings"  ';
    const ctx = (text: string) =>
      organizationContext({
        ...project,
        files: [{ path: project.main, text }],
      });
    const suggestion = (title: string) => ({
      ...empty,
      sections: [{ ...section, heading: title }],
    });
    const title = 'Résumé: "Findings"';
    await expect(academic(suggestion(title), ctx(heading))).resolves.toEqual(
      suggestion(heading),
    );
    const ambiguous = ctx(heading + "\n= " + title);
    await expect(academic(suggestion(title), ambiguous)).rejects.toThrow(
      /multiple headings/,
    );
    await expect(academic(suggestion(heading), ambiguous)).resolves.toEqual(
      suggestion(heading),
    );
    await expect(
      academic(suggestion("Methods"), ctx("= Methods\n= Methods")),
    ).rejects.toThrow(/available heading/);
    for (const mismatch of ["methods", "Method", "== Methods", "Subsection"]) {
      await expect(academic(suggestion(mismatch))).rejects.toThrow(
        /available heading/,
      );
    }
  });

  it("rejects ambiguous wrappers and repeated keys even when the last value is valid", async () => {
    const fenced = "```json\n" + JSON.stringify(plan) + "\n```";
    for (const reply of [
      fenced + fenced,
      JSON.stringify(empty) + fenced,
      fenced + JSON.stringify(empty),
      "[" + fenced + "]",
      JSON.stringify([plan]),
    ])
      await expect(academic(reply)).rejects.toThrow(
        InvalidOrganizationPlanError,
      );
    for (const reply of [
      '{"moves":[],"moves":[],"sections":[]}',
      '{"moves":[{"from":"/report.typ","from":"/x.png","to":"/p.png"}],"sections":[]}',
    ])
      await expect(academic(reply)).rejects.toThrow(/repeated a field/);
  });

  it("gives safe reasons without quoting untrusted output or automatically retrying", async () => {
    const model = respond({
      ...plan,
      moves: [move, { ...move, from: "PRIVATE.txt" }],
    });
    await expect(
      suggestOrganization(
        model,
        context(),
        "academic",
        "",
        new AbortController().signal,
      ),
    ).rejects.toThrow(
      /^Move 2 uses an unknown source\. Ask for exact file paths from the project context\.$/,
    );
    expect(model.seen).toHaveLength(1);
    await expect(academic(" ")).rejects.toThrow(/empty reply/);
    await expect(academic('{"moves":[')).rejects.toThrow(/incomplete JSON/);
    await expect(academic({ moves: [] })).rejects.toThrow(/two arrays/);
    await expect(
      academic({ ...plan, moves: [{ ...move, from: "./report.typ" }] }),
    ).rejects.toThrow(/main file/);
    await expect(
      academic({ ...plan, moves: Array(32).fill(move) }),
    ).rejects.toThrow(/32 moves/);
    for (const to of [
      "./.galley/config",
      "../x.png",
      "a/../x.png",
      ".git/config",
      "C:\\x.png",
      "https://example.org/x.png",
    ]) {
      await expect(
        academic({ ...plan, moves: [{ ...move, to }] }),
      ).rejects.toThrow(/unsafe or unsupported/);
    }
  });

  it("rejects malformed, unauthorized and oversized replies as a whole", async () => {
    for (const reply of [
      "a preface " + JSON.stringify(plan),
      " ".repeat(48_001) + JSON.stringify(empty),
      null,
      { moves: [] },
      { ...plan, deletes: [] },
      { ...plan, moves: [null] },
      { ...plan, moves: [{ ...move, text: "new text" }] },
      { ...plan, moves: [{ ...move, from: project.main }] },
      { ...plan, moves: [{ ...move, from: "/.galley/preferences.typ" }] },
      { ...plan, moves: [{ ...move, to: "/.galley/config" }] },
      { ...plan, moves: [{ ...move, to: "/a/../x.png" }] },
      { ...plan, sections: [{ ...section, heading: "= Invented" }] },
      { ...plan, moves: Array(32).fill(move) },
    ]) {
      await expect(
        suggestOrganization(
          respond(reply),
          context(),
          "academic",
          "",
          new AbortController().signal,
        ),
      ).rejects.toThrow(InvalidOrganizationPlanError);
    }
  });
});
