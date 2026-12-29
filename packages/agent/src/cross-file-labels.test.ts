/**
 * Roadmap #13 slice 3 — cross-file label index: pure, offline, framework-free.
 *
 * A `@ref` in one file may resolve to a `<label>` defined in ANOTHER file, so
 * this core composes the label union across ALL project files, and qualifies
 * every finding with the `path` of the file it belongs to.
 */
import { describe, it, expect } from "vitest";
import {
  allProjectLabelNames,
  crossFileRefDiagnostics,
  type ProjectTextFile,
} from "./cross-file-labels.js";
import { buildLabelIndex, labelNames } from "./labels.js";

describe("allProjectLabelNames", () => {
  it("returns an empty set for empty input", () => {
    expect(allProjectLabelNames([])).toEqual(new Set());
  });

  it("returns an empty set when no file defines a label", () => {
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "see @intro" },
      { path: "b.typ", text: "no labels here" },
    ];
    expect(allProjectLabelNames(files)).toEqual(new Set());
  });

  it("unions <label> names across every file (deduped)", () => {
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "intro <intro> and <shared>" },
      { path: "b.typ", text: "<methods> and <shared> again" },
    ];
    expect(allProjectLabelNames(files)).toEqual(
      new Set(["intro", "shared", "methods"]),
    );
  });

  it("agrees with per-file labelNames composed by hand", () => {
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "<x> <y>" },
      { path: "b.typ", text: "<z>" },
    ];
    const byHand = new Set(
      files.flatMap((f) => labelNames(buildLabelIndex(f.text))),
    );
    expect(allProjectLabelNames(files)).toEqual(byHand);
  });

  it("accepts a generator (general Iterable)", () => {
    function* gen(): Generator<ProjectTextFile> {
      yield { path: "a.typ", text: "<one>" };
      yield { path: "b.typ", text: "<two>" };
    }
    expect(allProjectLabelNames(gen())).toEqual(new Set(["one", "two"]));
  });
});

describe("crossFileRefDiagnostics", () => {
  it("returns no diagnostics for empty input", () => {
    expect(crossFileRefDiagnostics([], [])).toEqual([]);
  });

  it("does NOT flag a @ref that resolves to a <label> in another file", () => {
    // The core fix: file A refs a label DEFINED IN FILE B → not broken.
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "as in @methods we proceed" },
      { path: "b.typ", text: "the method <methods> is here" },
    ];
    expect(crossFileRefDiagnostics(files, [])).toEqual([]);
  });

  it("flags a genuinely-undefined @ref with the correct path and span", () => {
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "see @ghost now" },
    ];
    const diags = crossFileRefDiagnostics(files, []);
    expect(diags).toHaveLength(1);
    const d = diags[0]!;
    expect(d.severity).toBe("warning");
    expect(d.message).toContain("ghost");
    expect(d.path).toBe("a.typ");
    // span offsets are into THAT file's text; end exclusive, UTF-16.
    expect(d.span).toBeDefined();
    expect(d.span!.offset).toBe(4);
    expect(d.span!.endOffset).toBe(10);
    expect("see @ghost now".slice(d.span!.offset, d.span!.endOffset)).toBe(
      "@ghost",
    );
    // 1-based line/column derived from the file's own offsets.
    expect(d.span!.start).toEqual({ line: 1, column: 5 });
    expect(d.span!.end).toEqual({ line: 1, column: 11 });
  });

  it("does NOT flag a @ref whose name is a citation key", () => {
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "per @smith2020 we cite" },
    ];
    expect(crossFileRefDiagnostics(files, ["smith2020"])).toEqual([]);
    // ...but flags it when the key is absent.
    expect(crossFileRefDiagnostics(files, [])).toHaveLength(1);
  });

  it("qualifies each broken ref with the path of ITS file", () => {
    // a.typ: clean (refs a label defined in b). b.typ: a broken ref of its own.
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "see @shared here" },
      { path: "b.typ", text: "<shared> but also @missing" },
    ];
    const diags = crossFileRefDiagnostics(files, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.path).toBe("b.typ");
    expect(diags[0]!.message).toContain("missing");
    expect(diags[0]!.span!.offset).toBe(18);
    expect("<shared> but also @missing".slice(18, 26)).toBe("@missing");
  });

  it("reports diagnostics across multiple files, each path-qualified", () => {
    const files: ProjectTextFile[] = [
      { path: "a.typ", text: "@gone1" },
      { path: "b.typ", text: "ok <ok> @ok @gone2" },
    ];
    const diags = crossFileRefDiagnostics(files, []);
    expect(diags.map((d) => [d.path, d.message.includes("gone1") ? "g1" : "g2"]))
      .toEqual([
        ["a.typ", "g1"],
        ["b.typ", "g2"],
      ]);
  });

  it("resolves cite key OR cross-file label, and accepts generators for both", () => {
    function* fileGen(): Generator<ProjectTextFile> {
      yield { path: "x.typ", text: "@local @far @cited @bad" };
      yield { path: "y.typ", text: "defined <far> over here" };
    }
    function* keyGen(): Generator<string> {
      yield "cited";
    }
    // @local: undefined → bad. @far: cross-file label → ok. @cited: cite → ok.
    // @bad: undefined → bad. <local> not defined anywhere.
    const diags = crossFileRefDiagnostics(fileGen(), keyGen());
    expect(diags.map((d) => d.message.match(/@(\w+)/)![1]).sort()).toEqual([
      "bad",
      "local",
    ]);
    expect(diags.every((d) => d.path === "x.typ")).toBe(true);
  });
});

// First-boot lint fix (#20.2): comments are TEXT — the demo workspace's
// main.typ header comment mentions `@preview` and must not produce a warning,
// in the project-wide scan exactly as in the single-file one.
describe("crossFileRefDiagnostics ignores comments and raw blocks", () => {
  it("does not flag a @mention inside a line comment (the demo repro)", () => {
    const files: ProjectTextFile[] = [
      {
        path: "/main.typ",
        text: "// pure Typst — no @preview packages\nIntro <intro>\n@intro",
      },
    ];
    expect(crossFileRefDiagnostics(files, [])).toEqual([]);
  });

  it("still flags a real broken ref, with correct path and span after a comment", () => {
    const text = "// comment with @preview\nsee @missing here";
    const files: ProjectTextFile[] = [{ path: "/a.typ", text }];
    const diags = crossFileRefDiagnostics(files, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.path).toBe("/a.typ");
    expect(diags[0]!.message).toContain("@missing");
    const span = diags[0]!.span!;
    expect(text.slice(span.offset, span.endOffset)).toBe("@missing");
    expect(span.start).toEqual({ line: 2, column: 5 });
  });

  it("a <label> defined only inside a sibling's comment does not resolve a ref", () => {
    const files: ProjectTextFile[] = [
      { path: "/a.typ", text: "@ghost" },
      { path: "/b.typ", text: "// <ghost> commented out" },
    ];
    const diags = crossFileRefDiagnostics(files, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.path).toBe("/a.typ");
  });

  it("allProjectLabelNames skips labels inside comments", () => {
    const files: ProjectTextFile[] = [
      { path: "/a.typ", text: "real <kept> // and <dropped> in a comment" },
    ];
    expect(allProjectLabelNames(files)).toEqual(new Set(["kept"]));
  });
});

const refDiagnostics = (text: string, citeKeys: Iterable<string>) =>
  crossFileRefDiagnostics([{ path: "/main.typ", text }], citeKeys);

describe("one file's references", () => {
  it("returns no diagnostics for a doc with a real def + matching ref", () => {
    const src = "Intro <intro> see @intro here";
    expect(refDiagnostics(src, [])).toEqual([]);
  });

  it("returns no diagnostics for empty source", () => {
    expect(refDiagnostics("", [])).toEqual([]);
  });

  it("flags a ref to a missing label as a warning", () => {
    const src = "See @fig-1 here";
    const diags = refDiagnostics(src, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.severity).toBe("warning");
    expect(diags[0]!.message).toContain("fig-1");
  });

  it("does NOT flag a ref whose name is a citation key", () => {
    const src = "As shown by @smith2020 elsewhere";
    expect(refDiagnostics(src, ["smith2020"])).toEqual([]);
  });

  it("accepts a Set of citation keys", () => {
    const src = "As shown by @smith2020 elsewhere";
    expect(refDiagnostics(src, new Set(["smith2020"]))).toEqual([]);
  });

  it("accepts a generator of citation keys", () => {
    function* keys(): Generator<string> {
      yield "smith2020";
    }
    const src = "As shown by @smith2020 elsewhere";
    expect(refDiagnostics(src, keys())).toEqual([]);
  });

  it("flags one broken ref while leaving a valid cite and a valid label alone", () => {
    const src = "Fig <fig-1> see @fig-1 cite @smith2020 broken @missing end";
    const diags = refDiagnostics(src, ["smith2020"]);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("missing");
  });

  it("flags every broken occurrence of the same missing name", () => {
    const src = "@x and @x again";
    const diags = refDiagnostics(src, []);
    expect(diags).toHaveLength(2);
  });

  it("produces a span with correct offsets covering the ref token", () => {
    const src = "See @fig-1 here";
    const diags = refDiagnostics(src, []);
    const span = diags[0]!.span!;
    // "@fig-1" starts at index 4, ends (exclusive) at 10.
    expect(span.offset).toBe(4);
    expect(span.endOffset).toBe(10);
    expect(src.slice(span.offset, span.endOffset)).toBe("@fig-1");
  });

  it("derives 1-based line/column on a multi-line doc", () => {
    const src = "line one\nline two @fig-1 end\n";
    const diags = refDiagnostics(src, []);
    const span = diags[0]!.span!;
    // "@fig-1" is on line 2; "line two " is 9 chars before it (column 1-based -> 10).
    expect(span.start.line).toBe(2);
    expect(span.start.column).toBe(10);
    expect(span.end.line).toBe(2);
    expect(span.end.column).toBe(16); // exclusive end, 10 + len("@fig-1")=6
    // Offsets are absolute into the whole source.
    expect(src.slice(span.offset, span.endOffset)).toBe("@fig-1");
  });

  it("locates every ref like a plain line count, with either line ending", () => {
    const text = "\n@a é😀 @b\r\n\r\n@c @d\n  @e\r\ntail @f";
    const position = (offset: number) => ({
      line: text.slice(0, offset).split("\n").length,
      column: offset - text.lastIndexOf("\n", offset - 1),
    });
    const spans = refDiagnostics(text, []).map((d) => d.span!);
    expect(spans.map((s) => text.slice(s.offset, s.endOffset))).toEqual(["@a", "@b", "@c", "@d", "@e", "@f"]);
    for (const s of spans) {
      expect([s.start, s.end]).toEqual([position(s.offset), position(s.endOffset)]);
    }
  });

  it("does not mutate or depend on input order of citeKeys", () => {
    const src = "@a @b";
    expect(refDiagnostics(src, ["b", "a"])).toEqual([]);
  });
});

// First-boot lint fix (#20.2): `@…` mentioned inside a Typst comment (or raw
// block) is TEXT, not a reference — the demo's main.typ has a header comment
// mentioning `@preview` and must boot warning-free.
describe("one file's references ignore comments and raw blocks", () => {
  it("does not flag a @mention inside a line comment", () => {
    const src = "// pure Typst — no @preview packages here\nBody text.";
    expect(refDiagnostics(src, [])).toEqual([]);
  });

  it("does not flag a @mention inside a block comment", () => {
    const src = "before /* see @nothere\nand @also-not */ after";
    expect(refDiagnostics(src, [])).toEqual([]);
  });

  it("does not flag a @mention inside raw blocks", () => {
    const src = "inline `@raw-ref` and fenced:\n```\n@fenced-ref\n```\ndone";
    expect(refDiagnostics(src, [])).toEqual([]);
  });

  it("still flags a real broken ref outside the comment", () => {
    const src = "// harmless @preview mention\nSee @fig-1 here";
    const diags = refDiagnostics(src, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("fig-1");
  });

  it("a ref AFTER a comment keeps its exact line/column (strip preserves offsets)", () => {
    const src = "// a comment line\nx @broken";
    const diags = refDiagnostics(src, []);
    expect(diags).toHaveLength(1);
    const span = diags[0]!.span!;
    expect(src.slice(span.offset, span.endOffset)).toBe("@broken");
    expect(span.start).toEqual({ line: 2, column: 3 });
  });

  it("a trailing comment does not hide a real broken ref earlier on the line", () => {
    const src = '@broken stuff // and a @commented mention';
    const diags = refDiagnostics(src, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("@broken");
  });

  it("// inside a string is NOT a comment (URL case)", () => {
    const src = '#link("https://example.org") then @broken';
    const diags = refDiagnostics(src, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("@broken");
  });

  it("a bare web address hides neither a broken ref nor a label after it", () => {
    expect(refDiagnostics("see https://x.org then @missing", []).map((d) => d.message)).toEqual([
      "unknown reference @missing",
    ]);
    expect(refDiagnostics("= See https://x.org <links>\n@links", [])).toEqual([]);
  });

  it("a <label> inside a comment does not satisfy a real ref", () => {
    const src = "// <ghost> defined only in a comment\n@ghost";
    const diags = refDiagnostics(src, []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toContain("@ghost");
  });
});

// The bug this fixes, at the diagnostic layer: a document whose only `@` is an
// escaped one in an email address must produce no diagnostics at all.
describe("one file's references and an escaped at-sign", () => {
  it("reports nothing for an escaped email address", () => {
    expect(refDiagnostics("Contact: jane.doe\\@example.com", [])).toEqual([]);
  });

  it("still reports a genuinely broken ref in the same document", () => {
    const diags = refDiagnostics("mail jane\\@example.com, see @nope", []);
    expect(diags).toHaveLength(1);
    expect(diags[0]!.message).toBe("unknown reference @nope");
  });
});
