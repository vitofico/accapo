import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { ProjectSnapshot } from "@galley/collab";
import { prepareLatex } from "./export.js";
import { archiveLatex } from "./archive.js";
import article from "../templates/article/main.typ?raw";

function project(
  text: string,
  extra: Record<string, string> = {},
): ProjectSnapshot {
  return {
    mainFileId: "/main.typ",
    duplicatePaths: [],
    files: Object.entries({ "/main.typ": text, ...extra }).map(
      ([path, text]) => ({ path, text, fileId: path, deleted: false }),
    ),
  };
}
const custom = String.raw`\documentclass{article}
\title{ {{title}} }
\author{ {{author}} }
\begin{document}
\maketitle
{{body}}
\end{document}`;

describe("LaTeX export", () => {
  it.each(["IEEEtran", "elsarticle", "revtex4-2"] as const)(
    "maps Article into %s",
    (journal) => {
      const { tex, warnings } = prepareLatex({
        snapshot: project(article),
        template: { journal },
      });
      expect(warnings).toEqual([
        "Imports and style definitions are not evaluated.",
      ]);
      expect(tex).toContain("\\title{On the Convergence of Iterative Methods}");
      expect(tex).toContain("\\begin{abstract}");
      expect(tex).toContain("\\section{Introduction}");
      expect(tex).toContain("\\begin{tabular}{lll}");
      expect(tex).toContain("0.037716");
      expect(tex).not.toContain("#show");
      expect(tex.includes("\\maketitle")).toBe(journal !== "elsarticle");
      expect(
        tex.indexOf("\\begin{abstract}") < tex.indexOf("\\maketitle"),
      ).toBe(journal === "revtex4-2");
    },
  );
  it("uses a supplied preamble and preserves the material around the body", () => {
    const snapshot = project(
      '#set document(title: "A & B", author: ("One","Two"))\n= Methods <s>\n\nSee @s. *Bold* _italics_ 25% `\\input{x}`\n- first\n- second\n\n$ frac(alpha, 2) <= x_i^2 $ <eq>',
    );
    const { tex, warnings } = prepareLatex({
      snapshot,
      template: { tex: custom },
    });
    expect(warnings).toEqual([]);
    expect(tex).toContain("\\title{ A \\& B }");
    expect(tex).toContain("\\author{ One, Two }");
    expect(tex).toContain("\\ref{s}");
    expect(tex).toContain("\\textbf{Bold} \\emph{italics} 25\\%");
    expect(tex).toContain("\\textbackslash{}input\\{x\\}");
    expect(tex).toContain("\\begin{itemize}");
    expect(tex).toContain("\\frac{\\alpha }{2}");
    expect(tex).toContain("\\label{eq}\n\\end{equation}");
  });
  it("follows includes, packages only referenced assets and refuses missing bytes", async () => {
    const snapshot = project(
      'See @plot and @smith.\n#include "parts/results.typ"\n#bibliography("papers.bib")',
      {
        "/parts/results.typ":
          '#figure(image("../fig.png"),caption:[A & B]) <plot>',
        "/papers.bib": "@book{smith,title={A}}",
        "/private.typ": "private",
      },
    );
    snapshot.binaryFiles = [
      {
        path: "/fig.png",
        fileId: "f",
        hash: "hash",
        size: 3,
        mime: "image/png",
        deleted: false,
      },
    ];
    const result = prepareLatex({
      snapshot,
      template: { journal: "elsarticle" },
    });
    expect(result.tex).toContain("See \\ref{plot} and \\cite{smith}");
    expect(result.tex).toContain("\\caption{A \\& B}\n\\label{plot}");
    expect(result.tex).toContain("\\bibliography{references1}");
    await expect(archiveLatex(result, async () => undefined)).rejects.toThrow(
      "unavailable",
    );
    const files = unzipSync(
      await archiveLatex(result, async () => new Uint8Array([1, 2, 3])),
    );
    expect(Object.keys(files).sort()).toEqual([
      "figure1.png",
      "main.tex",
      "references1.bib",
      "review.txt",
    ]);
    expect(strFromU8(files["main.tex"]!)).toEqual(result.tex);
    expect(files["figure1.png"]).toEqual(new Uint8Array([1, 2, 3]));
  });
  it("warns before replacing a journal example and retains the class options", () => {
    const tex = custom
      .replace("{article}", "[draft]{IEEEtran}")
      .replace("{{body}}", "Example text");
    const result = prepareLatex({
      snapshot: project("New manuscript"),
      template: { tex },
    });
    expect(result.tex).toContain("[draft]{IEEEtran}");
    expect(result.tex).not.toContain("Example text");
    expect(result.warnings.join(" ")).toContain("entire example");
  });
  it.each(["", "{{body}}{{body}}", "% {{body}}"])(
    "rejects ambiguous marker %s",
    (marker) => {
      expect(() =>
        prepareLatex({
          snapshot: project("Paper"),
          template: { tex: custom.replace("{{body}}", marker) },
        }),
      ).toThrow("exactly one");
    },
  );
  it("leaves commented markers intact and only expands the active body", () => {
    const tex = custom.replace("{{body}}", "% {{body}}\n{{body}} % {{body}}");
    const result = prepareLatex({
      snapshot: project("Unique paragraph"),
      template: { tex },
    });
    expect(result.tex.match(/Unique paragraph/g)).toHaveLength(1);
    expect(result.tex.match(/% \{\{body\}\}/g)).toHaveLength(2);
  });
  it("rejects cyclic includes and reports unsupported code", () => {
    const template = { tex: custom };
    expect(() =>
      prepareLatex({ snapshot: project('#include "main.typ"'), template }),
    ).toThrow("Circular");
    const result = prepareLatex({
      snapshot: project("#unknown[Text] $unknown(x)$"),
      template,
    });
    expect(result.warnings.join(" ")).toContain("unknown");
    expect(result.tex).toContain("unknown[Text]");
  });
});
