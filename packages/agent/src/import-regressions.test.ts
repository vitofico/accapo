import { expect, it } from "vitest";
import { parseBibtex, dedupeEntries } from "./citation";
import { applyEdits } from "./apply-edits";
import { meaningChanges } from "./document-checks";
import { markdownToTypst } from "./md-to-typst";
import { latexToTypst } from "./latex-to-typst";
import { importLatexProject } from "./import-latex-project";

it("keeps corporate authors, quoted accents and multiline titles", () => {
  const [book] = parseBibtex(
    '@book{x,author={{Arts and Sciences} and Lee},title="A {\\"o}, B",year=2020}',
  );
  expect(book).toMatchObject({
    author: ["Arts and Sciences", "Lee"],
    title: "A ö, B",
    year: "2020",
  });
  expect(parseBibtex("@book{x,title={Study\n@home edition}}")[0]?.title).toBe(
    "Study @home edition",
  );
  expect(
    dedupeEntries([
      { key: "a", type: "book", title: "水" },
      { key: "b", type: "book", title: "火" },
    ]),
  ).toHaveLength(2);
});

it("tracks an inserted suffix after the prefix is replaced", () => {
  const result = applyEdits("ab", [
    { search: "b", replace: "XY" },
    { search: "aX", replace: "long" },
    { search: "Y", replace: "Z" },
  ]);
  expect(result).toMatchObject({
    ok: false,
    source: "ab",
    failures: [{ reason: "overlap" }],
  });
  expect(meaningChanges("2e5", "3e5")).toHaveLength(1);
  expect(meaningChanges("@doe.", "@doe")).toHaveLength(0);
});

it("keeps Markdown literal text, balanced destinations and closing-line prose", () => {
  const md = (s: string) => markdownToTypst(s).typst;
  expect(md("C:\\Users\\John")).toContain("\\\\Users");
  expect(md('[a [b] c](A_(B) "title")')).toBe('#link("A_(B)")[a \\[b\\] c]');
  expect(md("see ``a*b*c``")).toContain("a*b*c");
  expect(md("7. seven\n8. eight")).toMatch(/^7\./);
  expect(md("# Heading ##")).toBe("= Heading");
  expect(md("// text")).not.toMatch(/^\/\//);
  expect(md("a * b * c")).toContain("\\*");
  expect(md("~~~~\na\n~~~\nb\n~~~~")).toContain("~~~");
  for (const start of ["$$x", "$$\nx"])
    expect(md(start + "$$ then prose")).toContain("$ x $\n\nthen prose");
});

it("keeps TeX text on either side of delimiters and ignores commented terminators", () => {
  const tex = (s: string) => latexToTypst(s).typst;
  expect(tex("\\begin{document}Hello\\end{document}")).toBe("Hello");
  expect(
    tex("\\begin{document}\nA\n% \\end{document}\nB\n\\end{document}"),
  ).toContain("B");
  expect(tex("\\begin{equation}x\n+y\n\\end{equation} Next")).toContain(
    "$ x\n+y $\nNext",
  );
  expect(
    tex(
      [
        "\\begin{document}",
        "\\begin{verbatim}",
        "\\end{document}",
        "\\end{verbatim}",
        "Final chapter",
        "\\end{document}",
      ].join("\n"),
    ),
  ).toContain("Final chapter");
  const sample = "\\begin{equation}x\\end{equation} Next";
  expect(tex(sample)).toBe("$ x $\nNext");
  expect(tex("\\begin{verbatim}\n" + sample + "\n\\end{verbatim}")).toContain(
    sample,
  );
  expect(tex("\\section{Intro}\\label{intro}")).toBe("= Intro <intro>");
  expect(tex("\\[x\\] Next")).toBe("$ x $\nNext");
  expect(tex("\\textbf{a \\} b}")).toBe("*a } b*");
  expect(tex("\\texttt{a\\_b}")).toBe("`a_b`");
  expect(tex("x $a\\$b$")).toBe("x $a\\$b$");
});

it("preserves project files, literals and reference boundaries and reports missing or ambiguous resources", () => {
  const result = importLatexProject({
    resolveDocumentLinks: true,
    files: [
      {
        path: "main.tex",
        text: [
          "\\begin{document}",
          "\\input{missing} After",
          "\\verb|\\input{a}|",
          "\\input{a}",
          "GALLEYIMPORTDIRECTIVE0X",
          "\\includegraphics{thing}",
          "\\addbibresource{missing.bib}",
          "\\cite{k}s \\cite{k}...and",
          "\\bibliography{refs}",
          "\\end{document}",
        ].join("\n"),
      },
      { path: "a.tex", text: "A" },
      { path: "main.typ", text: "Existing" },
      { path: "refs.bib", text: "@article{k,title={Hello}}" },
      { path: "thing.png", binary: true },
      { path: "thing.jpg", binary: true },
    ],
  });
  expect(new Set(result.files.map((f) => f.path)).size).toBe(
    result.files.length,
  );
  expect(result.files.some((f) => f.text === "Existing")).toBe(true);
  const main = result.files.find((f) => f.path === "/main.typ")!.text;
  expect(main).toContain("\n After");
  expect(main).toContain("GALLEYIMPORTDIRECTIVE0X");
  expect(main.match(/#include/g)).toHaveLength(1);
  expect(main).toContain("#ref(<k>)s #ref(<k>)...and");
  expect(result.report.unresolvedIncludes.map((i) => i.target)).toContain(
    "missing.bib",
  );
  expect(result.report.warnings.map((i) => i.kind)).toContain(
    "ambiguous-graphic",
  );
});
