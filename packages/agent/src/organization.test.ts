import { describe, expect, it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import { organizationHeadings, organizeProject } from "./organization.js";

function project(text: string): ProjectInput {
  return {
    kind: "project",
    main: "/main.typ",
    files: [
      { path: "/main.typ", text },
      {
        path: "/old/draft.typ",
        text: '#image("../img.png")\n#bibliography("/lib.bib")',
      },
      { path: "/lib.bib", text: 'Example #image("img.png")' },
      { path: "/.galley/instructions", text: "Private" },
    ],
    binaryFiles: [{ path: "/img.png", bytes: new Uint8Array([5, 6]) }],
  };
}

const image = { from: "/img.png", to: "/figures/a.png" };
const chapter = { from: "/old/draft.typ", to: "/chapter.typ" };
const intro = { from: "/main.typ", heading: "= Intro", to: "/parts/intro.typ" };

describe("workspace organization", () => {
  it("extracts complete sections in source order and repairs nested and absolute paths", () => {
    const source = project(
      [
        '#import "@preview/example:1.0.0": *',
        "= Intro",
        "== Background",
        '#figure(image("img.png", width: 10pt))',
        "",
        "= Methods",
        '#include "old/draft.typ"',
        "= Results <out>",
        '#image("/img.png")',
      ].join("\r\n"),
    );
    const snapshot = structuredClone(source);
    const after = organizeProject(source, {
      moves: [chapter, image, { from: "/lib.bib", to: "/refs/lib.bib" }],
      sections: [
        { ...intro, heading: "= Results <out>", to: "/parts/results.typ" },
        intro,
      ],
    });
    expect(source).toEqual(snapshot);
    expect(after.main).toBe("/main.typ");
    expect(after.files).toEqual([
      {
        path: "/main.typ",
        text: '#import "@preview/example:1.0.0": *\r\n#include "parts/intro.typ"\r\n= Methods\r\n#include "chapter.typ"\r\n#include "parts/results.typ"',
      },
      {
        path: chapter.to,
        text: '#image("figures/a.png")\n#bibliography("/refs/lib.bib")',
      },
      { ...source.files[2], path: "/refs/lib.bib" },
      source.files[3],
      {
        path: intro.to,
        text: '= Intro\r\n== Background\r\n#figure(image("../figures/a.png", width: 10pt))\r\n\r\n',
      },
      {
        path: "/parts/results.typ",
        text: '= Results <out>\r\n#image("/figures/a.png")',
      },
    ]);
    expect(after.binaryFiles).toEqual([
      { path: image.to, bytes: source.binaryFiles![0]!.bytes },
    ]);
  });

  it("moves and extracts the same source, preserving the old import binding", () => {
    const input = project(
      '#import "old/draft.typ"\n#import "old/draft.typ": *\n#import "./old/draft.typ" as m',
    );
    input.files[1]!.text =
      '= Intro\n#let data = read("../lib.bib")\n= More\n#image("../img.png")';
    const result = organizeProject(input, {
      moves: [chapter],
      sections: [{ ...intro, from: chapter.from }],
    });
    expect(result.files[0]!.text).toBe(
      '#import "chapter.typ" as draft\n#import "chapter.typ": *\n#import "chapter.typ" as m',
    );
    expect(result.files[1]!.text).toBe(
      '#include "parts/intro.typ"\n= More\n#image("img.png")',
    );
    expect(result.files.at(-1)!.text).toBe(
      '= Intro\n#let data = read("../lib.bib")\n',
    );
  });

  it("ignores literal prose, comments, raw examples, escapes and strings", () => {
    const prose = [
      'Please include "old/draft.typ" and image("img.png")',
      '#block[image("img.png")]',
      '/* #image("img.png") /* nested */ */',
      '// #image("img.png")',
      '\`#image("img.png")\`',
      '\\#image("img.png")',
      '#let file = "img.png"',
      '#text("image(\\"img.png\\")")',
    ].join("\n");
    const result = organizeProject(project(prose), {
      moves: [image, chapter],
      sections: [],
    });
    expect(result.files[0]?.text).toBe(prose);
  });

  it("repairs images in page set rules", () => {
    const input = project('#set page(background: image("img.png"))');
    const result = organizeProject(input, { moves: [image], sections: [] });
    expect(result.files[0]?.text).toBe(
      '#set page(background: image("figures/a.png"))',
    );
  });

  it("offers only unambiguous top-level headings", () => {
    const text = [
      "= Intro",
      "== Child",
      "/*",
      "= Comment",
      "*/",
      "#block[",
      "= Nested",
      "]",
      "```typst",
      "= Raw",
      "```",
      "= Repeat",
      "= Repeat",
      "=",
      "  = Indented",
      "= Last <label>",
    ].join("\n");
    expect(organizationHeadings(text)).toEqual(["= Intro", "= Last <label>"]);
    const result = organizeProject(project(text), {
      moves: [],
      sections: [intro],
    });
    expect(result.files.at(-1)?.text).toBe(
      text.slice(0, text.indexOf("= Repeat")),
    );
  });

  it.each([
    "= Other",
    "== Intro",
    "= Intro\n= Intro",
    "/*\n= Intro\n*/",
    "#block[\n= Intro\n]",
  ])("rejects ambiguous or missing headings in %s", (text) => {
    expect(() =>
      organizeProject(project(text), { moves: [], sections: [intro] }),
    ).toThrow(/heading/);
  });

  it.each(
    [
      [image, image],
      [chapter, { ...chapter, to: "/other.typ" }],
      [{ ...chapter, from: "/main.typ" }],
      [{ ...chapter, from: "/missing.typ" }],
      [{ ...chapter, from: "/.galley/instructions", to: "/instructions" }],
      ...[
        "/.galley/instructions.typ",
        "/.git/config.typ",
        "/../file.typ",
        "/a//file.typ",
        "/file.txt",
        '/bad".typ',
        "foo.typ",
        "/MAIN.typ",
        "/main.typ/other.typ",
      ].map((to) => [{ ...chapter, to }]),
    ].map((moves) => ({ moves })),
  )("rejects unsafe moves $moves", ({ moves }) => {
    expect(() =>
      organizeProject(project(""), { moves, sections: [] }),
    ).toThrow();
  });

  it.each(
    [
      [intro, { ...intro, to: "/other.typ" }],
      [{ ...intro, to: "/data.json" }],
      [{ ...intro, to: chapter.to }],
      [{ ...intro, from: "/img.png" }],
    ].map((sections) => ({ sections })),
  )("rejects conflicting extractions $sections", ({ sections }) => {
    expect(() =>
      organizeProject(project("= Intro"), { moves: [chapter], sections }),
    ).toThrow();
  });

  it.each([
    "#image(name)",
    '#image("img" + ".png")',
    "#include path",
    '#include "old/" + text',
    '#read("../file")',
  ])("fails closed for unsupported references in %s", (text) => {
    expect(() =>
      organizeProject(project(text), { moves: [image], sections: [] }),
    ).toThrow();
  });

  it("leaves a project unmodified when no operations are suggested", () => {
    const input = project("#image(name)");
    expect(organizeProject(input, { moves: [], sections: [] })).toEqual(input);
  });
});
