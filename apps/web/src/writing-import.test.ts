import { describe, it, expect } from "vitest";
import { prepareProjectImport } from "./components/native-project-import.js";
import { convert } from "./components/ImportPanel.js";
import { tableSource } from "./components/DataInsert.js";
import { withAlt, literalImages } from "./writing-insert.js";
const main = String.raw`\documentclass{article}
\addbibresource{refs.bib}
\graphicspath{{figures/}}
\begin{document}
See \cite{smith} and \ref{fig:one}.
\include{chapters/results}
\end{document}`;
const figure = String.raw`\begin{figure}
\includegraphics{plot}
\caption{A reference figure}
\label{fig:one}
\end{figure}`;
const csv = 'X,Y,Z\n"x,y",,"#text()"';
const chart = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="10"/></svg>',
);
function review(body = figure) {
  return prepareProjectImport({
    files: [
      { path: "main.tex", text: main },
      { path: "chapters/results.tex", text: body },
      { path: "figures/plot.svg", binary: true, bytes: chart },
      {
        path: "old.tex",
        text: "\\addbibresource{old.bib}\n\\printbibliography",
      },
      { path: "old.bib", text: "@misc{unrelated,title={Unrelated}}" },
      {
        path: "refs.bib",
        text: "@article{smith, title={Article}, year={2026}, author={Smith, A.}, journal={Journal}}",
      },
    ],
  });
}
describe("workspace conversions", () => {
  it("binds links to reachable declarations and the actual image", () => {
    const result = review();
    const text = result.files.find((f) => f.path === "/main.typ")!.text;
    expect(text).toContain("@smith and @fig:one.");
    expect(text).toContain('#bibliography("/refs.bib")');
    expect(text).not.toContain("old.bib");
    expect(
      result.files.find((f) => f.path === "/chapters/results.typ")!.text,
    ).toContain('image("/figures/plot.svg")');
    expect(result.report.warnings.map((x) => x.kind)).toContain(
      "orphan-bibliography",
    );
  });
  it("preserves complex floats and unsupported references for manual review", () => {
    const block = figure.replace(
      "\\caption{A reference figure}",
      "\\caption{Panel A}\n\\includegraphics{plot2}\n\\caption{Panel B}",
    );
    const r = review(block + "\n\\cite{missing} \\cite[see][p. 2]{smith}");
    const reported = r.report.unconverted.map((m) => m.snippet);
    expect(reported).toEqual(
      expect.arrayContaining([
        block,
        "\\cite{missing}",
        "\\cite[see][p. 2]{smith}",
        "\\ref{fig:one}",
      ]),
    );
    const sequence = review(
      figure.replace("\\caption", "\\includegraphics{plot2}\n\\caption"),
    );
    expect(
      sequence.files.find((f) => f.path === "/chapters/results.typ")!.text,
    ).toContain(
      'grid(columns: 2, image("/figures/plot.svg"), image("/chapters/plot2"))',
    );
  });
  it("reports uncertain math on the original line", () => {
    const r = convert(
      "latex",
      "$x+y$\n$\\frac{x}{2}$\n$\\sqrt{a}$\n$\\sqrt{\\sqrt{x}}$\n$\\zzz{x}$",
    );
    expect(r.typst).toContain("$frac(x, 2)$");
    expect(r.typst).toContain("$sqrt(a)$");
    expect(r.report.map((e) => e.line)).toEqual([4, 5]);
  });
  it("compiles linked figures, citations, escaped alt, table and math with the actual Typst engine", async () => {
    const { createNodeEngine } = await import("../../compile/src/engine.js");
    const engine = await createNodeEngine();
    const result = review();
    const mainFile = result.files.find((f) => f.path === "/main.typ")!;
    mainFile.text +=
      "\n\n" +
      tableSource(csv, "1.1:2.3", true, "right", "caption") +
      "\n\n$ mat(a, b; c, d) $ <eq:m>\n$frac(x, 2)$";
    const ch = result.files.find((f) => f.path === "/chapters/results.typ")!;
    ch.text = withAlt(ch.text, literalImages(ch.text)[0]!.offset, 'a "quote"');
    const compiled = await engine.export({
      kind: "project",
      main: "/main.typ",
      files: result.files,
      binaryFiles: result.binaryFiles,
    });
    expect(compiled.ok, JSON.stringify(compiled.diagnostics)).toBe(true);
  }, 60_000);
});
