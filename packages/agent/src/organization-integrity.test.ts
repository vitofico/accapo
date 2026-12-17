import type { ProjectInput } from "@galley/shared";
import { describe, expect, it } from "vitest";
import { verifyOrganizationSource } from "./organization-integrity.js";
import type { OrganizationSuggestion } from "./organization.js";

const chapter = { from: "/old.typ", to: "/book/new.typ" };
const asset = { from: "/chart.png", to: "/images/plot.png" };
const intro = { from: chapter.from, heading: "= Intro", to: "/parts/a.typ" };
const end = { from: chapter.from, heading: "= End", to: "/parts/b.typ" };
const plan: OrganizationSuggestion = {
  moves: [chapter, asset],
  sections: [end, intro],
};

const before: ProjectInput = {
  kind: "project",
  main: "/main.typ",
  files: [
    {
      path: "/main.typ",
      text: '#import "./old.typ"\n#import "dir/../old.typ": *',
    },
    {
      path: chapter.from,
      text: [
        '// #include "../parts/a.typ"',
        "= Intro",
        '// 🧪 #image("chart.png")  ',
        '#figure(image("chart.png"))',
        "= Stay",
        '#image("/chart.png")',
        "= End",
        "No final newline.",
      ].join("\r\n"),
    },
    { path: "/inactive.typ", text: '#import "old.typ" as m\n// scratch' },
    { path: "/notes.txt", text: "e\u0301\t" },
    { path: "/.galley/instructions", text: "Private" },
  ],
  binaryFiles: [{ path: asset.from, bytes: new Uint8Array([5]) }],
};

// Handwritten independently of the forward transform, in a different order.
const after: ProjectInput = {
  kind: "project",
  main: "/main.typ",
  files: [
    { path: "/notes.txt", text: "e\u0301\t" },
    {
      path: "/main.typ",
      text: '#import "book/new.typ" as old\n#import "book/new.typ": *',
    },
    {
      path: intro.to,
      text: '= Intro\r\n// 🧪 #image("chart.png")  \r\n#figure(image("../images/plot.png"))\r\n',
    },
    {
      path: chapter.to,
      text: [
        '// #include "../parts/a.typ"',
        '#include "../parts/a.typ"',
        "= Stay",
        '#image("/images/plot.png")',
        '#include "../parts/b.typ"',
      ].join("\r\n"),
    },
    { path: "/inactive.typ", text: '#import "book/new.typ" as m\n// scratch' },
    { path: "/.galley/instructions", text: "Private" },
    { path: end.to, text: "= End\r\nNo final newline." },
  ],
  binaryFiles: [{ path: asset.to, bytes: new Uint8Array([5]) }],
};

describe("organization source integrity", () => {
  it("reverses mixed moves, extractions and many-to-one reference spellings", () => {
    verifyOrganizationSource(before, after, plan);
  });

  it.each([
    ["/main.typ", "as old", "as bad"],
    ["/main.typ", " as old", ""],
    ["/main.typ", "book/new.typ", "book/old.typ"],
    ["/inactive.typ", "as m", "as n"],
    ["/inactive.typ", "scratch", "scratch "],
    ["/notes.txt", "e\u0301", "é"],
    ["/.galley/instructions", "Private", "Changed"],
    [intro.to, "chart.png", "../images/plot.png"],
    [intro.to, "  \r\n", "\r\n"],
    [intro.to, "../images/plot.png", "../images/lost.png"],
    [end.to, "newline.", "newline.\n"],
    [end.to, "No final", "No finalNo final"],
    [chapter.to, "\r\n#include", "\n#include"],
    [chapter.to, "\r\n#include", "\r\n// #include"],
    [chapter.to, "../parts/b.typ", "../parts/a.typ"],
    [chapter.to, "= Stay", "= Lost"],
  ])("rejects a change in %s from %j to %j", (path, old, replacement) => {
    const changed = structuredClone(after);
    const file = changed.files.find((f) => f.path === path)!;
    expect(file.text).toContain(old);
    file.text = file.text.replace(old, replacement);
    expect(() => verifyOrganizationSource(before, changed, plan)).toThrow();
  });

  const corruptions: Record<string, (input: ProjectInput) => void> = {
    "wrong main": (p) => {
      p.main = chapter.to;
    },
    "missing section": (p) => p.files.pop(),
    "duplicate source": (p) => p.files.push(p.files[0]!),
    "extra source": (p) => p.files.push({ path: "/extra.typ", text: "" }),
    "missing asset": (p) => p.binaryFiles!.pop(),
    "duplicate asset": (p) => p.binaryFiles!.push(p.binaryFiles![0]!),
    "unexpected asset": (p) =>
      p.binaryFiles!.push({ path: "/x.png", bytes: new Uint8Array() }),
    "text and asset collision": (p) =>
      p.files.push({ path: asset.to, text: "" }),
  };
  it.each(Object.entries(corruptions))("rejects %s", (_, corrupt) => {
    const changed = structuredClone(after);
    corrupt(changed);
    expect(() => verifyOrganizationSource(before, changed, plan)).toThrow();
  });

  it("refuses to recover ambiguous original headings from one file twice", () => {
    const original: ProjectInput = {
      kind: "project",
      main: chapter.from,
      files: [{ path: chapter.from, text: "= End\n= End\n" }],
    };
    const candidate: ProjectInput = {
      ...original,
      files: [
        { path: chapter.from, text: '#include "parts/b.typ"\n'.repeat(2) },
        { path: end.to, text: "= End\n" },
      ],
    };
    expect(() =>
      verifyOrganizationSource(original, candidate, {
        moves: [],
        sections: [end],
      }),
    ).toThrow(/Missing organization file/);
  });

  it("preserves unrelated computed references when only splitting", () => {
    const original = structuredClone(before);
    original.files[2]!.text = "#image(path)";
    const candidate = structuredClone(original);
    candidate.files[1]!.text =
      candidate.files[1]!.text.split("= End")[0] + '#include "parts/b.typ"';
    candidate.files.push({ path: end.to, text: "= End\r\nNo final newline." });
    verifyOrganizationSource(original, candidate, {
      moves: [],
      sections: [end],
    });
  });
});
