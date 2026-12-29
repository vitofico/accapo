/**
 * Roadmap #15.2: LaTeX → Typst common-subset structural converter. These tests
 * pin the wedge — deterministic mapping of the common document subset, verbatim
 * pass-through of inline math, and HONEST reporting of everything unconverted
 * (the agent loop repairs the rest). PURE, offline, dependency-free.
 */
import { describe, it, expect } from "vitest";
import { EnvMarkerIndex, latexToTypst, escapeTypstString, escapeTypstComment } from "./latex-to-typst.js";

describe("latexToTypst — headings", () => {
  it("maps section/subsection/subsubsection to =/==/===", () => {
    const { typst } = latexToTypst(
      "\\section{Intro}\n\\subsection{Background}\n\\subsubsection{Detail}",
    );
    expect(typst).toContain("= Intro");
    expect(typst).toContain("== Background");
    expect(typst).toContain("=== Detail");
  });
});

describe("latexToTypst — inline markup", () => {
  it("maps textbf to *…*", () => {
    expect(latexToTypst("\\textbf{bold}").typst).toContain("*bold*");
  });

  it("maps textit and emph to _…_", () => {
    expect(latexToTypst("\\textit{a}").typst).toContain("_a_");
    expect(latexToTypst("\\emph{b}").typst).toContain("_b_");
  });

  it("maps texttt to backtick raw", () => {
    expect(latexToTypst("\\texttt{code}").typst).toContain("`code`");
  });

  it("quotes a texttt body so an interior backtick can't break out", () => {
    // Typst reads two backticks as an empty span, so a longer fence is no way out.
    expect(latexToTypst("\\texttt{a`b}").typst).toBe('#raw("a`b")');
    expect(latexToTypst('\\texttt{``"x\\y}[1]').typst).toBe('#raw("``\\"x\\\\y");\\[1\\]');
    // plain bodies still use the single-backtick form.
    expect(latexToTypst("\\texttt{x}").typst).toContain("`x`");
  });

  it("maps a line break \\\\ to a Typst line break", () => {
    const { typst } = latexToTypst("line one \\\\ line two");
    expect(typst).toContain("\\");
    expect(typst).toContain("line one");
    expect(typst).toContain("line two");
  });

  it("handles nested markup inside a heading", () => {
    const { typst } = latexToTypst("\\section{A \\textbf{B} C}");
    expect(typst).toContain("= A *B* C");
  });
});

describe("latexToTypst — lists", () => {
  it("maps itemize \\item to - bullets", () => {
    const src = "\\begin{itemize}\n\\item first\n\\item second\n\\end{itemize}";
    const { typst } = latexToTypst(src);
    expect(typst).toContain("- first");
    expect(typst).toContain("- second");
  });

  it("maps enumerate \\item to + bullets", () => {
    const src = "\\begin{enumerate}\n\\item one\n\\item two\n\\end{enumerate}";
    const { typst } = latexToTypst(src);
    expect(typst).toContain("+ one");
    expect(typst).toContain("+ two");
  });
});

describe("latexToTypst — math", () => {
  it("passes inline $...$ through verbatim", () => {
    const { typst } = latexToTypst("Euler: $e^{i\\pi} + 1 = 0$ done");
    expect(typst).toContain("$e^{i\\pi} + 1 = 0$");
  });

  it("does not escape special chars inside inline math", () => {
    const { typst } = latexToTypst("$a_b * c$");
    expect(typst).toContain("$a_b * c$");
  });

  it("maps display \\[...\\] to a Typst block equation", () => {
    const { typst } = latexToTypst("\\[ x^2 + y^2 = z^2 \\]");
    expect(typst).toContain("$ x^2 + y^2 = z^2 $");
  });

  it("maps an equation environment to a Typst block equation", () => {
    const { typst } = latexToTypst("\\begin{equation}\nE = mc^2\n\\end{equation}");
    expect(typst).toContain("$");
    expect(typst).toContain("E = mc^2");
  });

  it("lifts \\label out of an equation into a Typst post-block label (G6)", () => {
    const { typst } = latexToTypst(
      "\\begin{equation}\n  \\label{eq:gap}\n  E = mc^2\n\\end{equation}",
    );
    expect(typst).toBe("$ E = mc^2 $ <eq:gap>");
  });

  it("lifts \\label out of a \\[...\\] display block (G6)", () => {
    const { typst } = latexToTypst("\\[ x^2 = y \\label{eq:sq} \\]");
    expect(typst).toBe("$ x^2 = y $ <eq:sq>");
  });

  it("lifts \\label out of displaymath (G6)", () => {
    const { typst } = latexToTypst(
      "\\begin{displaymath}\nx = 1 \\label{eq.dot:1-a}\n\\end{displaymath}",
    );
    expect(typst).toBe("$ x = 1 $ <eq.dot:1-a>");
  });

  it("a label-free equation is byte-identical (G6 additive — no regression)", () => {
    const { typst } = latexToTypst("\\begin{equation}\nE = mc^2\n\\end{equation}");
    expect(typst).toBe("$ E = mc^2 $");
  });

  it("drops a label with an unsafe key rather than injecting it (G6 safety)", () => {
    const { typst } = latexToTypst("\\begin{equation}\nx \\label{bad>key}\n\\end{equation}");
    // The unsafe `>` key is NOT emitted as a label, but it IS still stripped
    // from the math body (it would otherwise be literal junk).
    expect(typst).toBe("$ x $");
    expect(typst).not.toContain("<bad>");
  });

  it("does NOT lift a label out of inline $...$ math (G6 scope — display only)", () => {
    const { typst } = latexToTypst("see $a = b \\label{x}$ here");
    // Inline math is untouched; the label stays inside the inline body.
    expect(typst).toContain("$a = b \\label{x}$");
  });
});

describe("latexToTypst — preamble & document", () => {
  it("strips the preamble before \\begin{document}", () => {
    const src = [
      "\\documentclass{article}",
      "\\usepackage{amsmath}",
      "\\begin{document}",
      "\\section{Body}",
      "\\end{document}",
    ].join("\n");
    const { typst } = latexToTypst(src);
    expect(typst).toContain("= Body");
    expect(typst).not.toContain("documentclass");
    expect(typst).not.toContain("usepackage");
    expect(typst).not.toContain("\\end{document}");
  });

  it("converts comments to Typst // (or drops them) without leaking %", () => {
    const { typst } = latexToTypst("real text % a trailing comment");
    expect(typst).toContain("real text");
    expect(typst).not.toContain("% a trailing comment");
  });
});

describe("latexToTypst — escaping plain text", () => {
  it("escapes Typst-special characters in plain runs", () => {
    const { typst } = latexToTypst("cost is #5 and a*b and x_y and @ref and a<b and `tick`");
    expect(typst).toContain("\\#5");
    expect(typst).toContain("a\\*b");
    expect(typst).toContain("x\\_y");
    expect(typst).toContain("\\@ref");
    expect(typst).toContain("a\\<b");
    expect(typst).toContain("'tick'");
  });
});

describe("latexToTypst — unconverted catalog (honest)", () => {
  it("records an unknown command and does not silently drop it", () => {
    const { typst, unconverted } = latexToTypst("before \\todo{fix me} after");
    const item = unconverted.find((u) => u.snippet.includes("todo"));
    expect(item).toBeDefined();
    expect(item!.kind).toBe("unknown-command");
    expect(item!.line).toBe(1);
    // The raw text survives somewhere (not silently lost).
    expect(typst).toContain("todo");
  });

  it("reports the correct 1-based line for an unknown command", () => {
    const src = "\\section{Title}\nplain line\n\\unknownmacro{x}";
    const { unconverted } = latexToTypst(src);
    const item = unconverted.find((u) => u.snippet.includes("unknownmacro"));
    expect(item).toBeDefined();
    expect(item!.line).toBe(3);
  });

  it("records a tabular environment as unconverted", () => {
    const src = "\\begin{tabular}{ll}\na & b \\\\\nc & d \\\\\n\\end{tabular}";
    const { unconverted } = latexToTypst(src);
    const item = unconverted.find((u) => u.kind === "environment" || u.snippet.includes("tabular"));
    expect(item).toBeDefined();
    expect(item!.snippet).toContain("tabular");
  });

  it("records \\cite as unconverted and leaves a marker", () => {
    const { typst, unconverted } = latexToTypst("As shown \\cite{smith2020}.");
    expect(unconverted.some((u) => u.snippet.includes("cite"))).toBe(true);
    expect(typst).toContain("smith2020");
  });
});

describe("latexToTypst — edge cases", () => {
  it("returns empty typst and no unconverted for empty input", () => {
    const { typst, unconverted } = latexToTypst("");
    expect(typst.trim()).toBe("");
    expect(unconverted).toEqual([]);
  });

  it("passes plain prose through unchanged (no special chars)", () => {
    const { typst } = latexToTypst("Just some ordinary words.");
    expect(typst).toContain("Just some ordinary words.");
  });
});

// ---------------------------------------------------------------------------
// G3: verbatim → Typst raw block
// ---------------------------------------------------------------------------
describe("latexToTypst — verbatim → raw block (G3)", () => {
  it("wraps a verbatim body in a fenced raw block, content literal", () => {
    const src = "\\begin{verbatim}\nfor d in 3 4 5; do\n  run.py --degree $d\ndone\n\\end{verbatim}";
    const { typst, unconverted } = latexToTypst(src);
    expect(typst).toBe("```\nfor d in 3 4 5; do\n  run.py --degree $d\ndone\n```");
    // The body is LITERAL — no math escaping, no inline conversion.
    expect(typst).toContain("--degree $d"); // raw `$`, NOT `\$`
    // Not recorded as unconverted.
    expect(unconverted.filter((u) => u.kind === "environment")).toHaveLength(0);
  });

  it("treats lstlisting the same as verbatim", () => {
    const src = "\\begin{lstlisting}\nint x = #5;\n\\end{lstlisting}";
    const { typst, unconverted } = latexToTypst(src);
    expect(typst).toBe("```\nint x = #5;\n```");
    expect(unconverted.filter((u) => u.kind === "environment")).toHaveLength(0);
  });

  it("preserves an empty verbatim body as an empty raw block", () => {
    const { typst } = latexToTypst("\\begin{verbatim}\n\\end{verbatim}");
    expect(typst).toBe("```\n\n```");
  });

  it("guards a body containing a triple-backtick run with a longer fence", () => {
    // The body itself contains ``` — the fence must be LONGER than any backtick
    // run inside so the body cannot break out of the raw block.
    const src = "\\begin{verbatim}\nmd: ```code```\n\\end{verbatim}";
    const { typst } = latexToTypst(src);
    expect(typst).toBe("````\nmd: ```code```\n````");
  });

  it("guards an even longer backtick run with a still-longer fence", () => {
    const src = "\\begin{verbatim}\n````\n\\end{verbatim}";
    const { typst } = latexToTypst(src);
    expect(typst).toBe("`````\n````\n`````");
  });
});

// ---------------------------------------------------------------------------
// G3: figure / table floats → #figure(...)
// ---------------------------------------------------------------------------
describe("latexToTypst — figure/table → #figure (G3)", () => {
  it("converts a figure with includegraphics + caption + label", () => {
    const src = [
      "\\begin{figure}[t]",
      "  \\centering",
      "  \\includegraphics[width=0.7\\linewidth]{figures/gap}",
      "  \\caption{Histogram of values.}",
      "  \\label{fig:gap}",
      "\\end{figure}",
    ].join("\n");
    const { typst, unconverted } = latexToTypst(src);
    expect(typst).toBe(
      '#figure(\n  image("figures/gap", width: 70%),\n  caption: [Histogram of values.],\n) <fig:gap>',
    );
    expect(unconverted.filter((u) => u.kind === "environment")).toHaveLength(0);
  });

  it("reports an includegraphics option that has no counterpart", () => {
    const src =
      "\\begin{figure}\n\\includegraphics[scale=0.5]{a/b.png}\n\\end{figure}";
    const { typst, unconverted } = latexToTypst(src);
    expect(typst).toContain('image("a/b.png")');
    expect(unconverted).toEqual([
      {
        kind: "image-option",
        line: 2,
        snippet: "\\includegraphics[scale=0.5]",
      },
    ]);
  });

  it("runs inline conversion on the caption text", () => {
    const src = [
      "\\begin{figure}",
      "  \\includegraphics{x.png}",
      "  \\caption{A \\textbf{bold} caption with $x^2$.}",
      "\\end{figure}",
    ].join("\n");
    const { typst } = latexToTypst(src);
    expect(typst).toContain("caption: [A *bold* caption with $x^2$.]");
  });

  it("emits a figure with no caption and no label cleanly", () => {
    const src = "\\begin{figure}\n\\includegraphics{x.png}\n\\end{figure}";
    const { typst } = latexToTypst(src);
    expect(typst).toBe('#figure(\n  image("x.png"),\n)');
  });

  it("converts a table float with includegraphics", () => {
    const src = [
      "\\begin{table}",
      "  \\includegraphics{t.png}",
      "  \\caption{Fitted constants.}",
      "\\end{table}",
    ].join("\n");
    const { typst } = latexToTypst(src);
    expect(typst).toBe('#figure(\n  image("t.png"),\n  caption: [Fitted constants.],\n)');
  });

  it("routes the image path through escapeTypstString (no injection)", () => {
    const src = '\\begin{figure}\n\\includegraphics{a"b.png}\n\\end{figure}';
    const { typst } = latexToTypst(src);
    expect(typst).toContain('image("a\\"b.png")');
  });

  it("falls back to a comment for a figure WITHOUT includegraphics", () => {
    // A tabular-only table/figure has no image body → keep the comment behavior
    // and still record it unconverted (do not emit an empty #figure).
    const src = [
      "\\begin{table}",
      "  \\begin{tabular}{ll}a & b\\\\\\end{tabular}",
      "  \\caption{No image here.}",
      "\\end{table}",
    ].join("\n");
    const { typst, unconverted } = latexToTypst(src);
    expect(typst).not.toContain("#figure");
    expect(typst).toContain("// \\begin{table}");
    expect(unconverted.filter((u) => u.kind === "environment")).toHaveLength(1);
  });

  it("keeps align as a reported comment (out of scope — agent repairs math)", () => {
    const src = "\\begin{align}\nx &= y \\\\\n\\end{align}";
    const { typst, unconverted } = latexToTypst(src);
    expect(typst).toContain("// \\begin{align}");
    expect(unconverted.filter((u) => u.kind === "environment")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// #22.2 SEC-22.2-7: unmatched environments must not be quadratic
// ---------------------------------------------------------------------------
describe("latexToTypst — unmatched environments are bounded (SEC-22.2-7)", () => {
  // Count line reads instead of using elapsed time, which varies wildly
  // with concurrent compiles and garbage collection on CI.
  it.each(["same", "distinct"] as const)("indexes %s-name openers in one pass", (kind) => {
    const names = Array.from({ length: 4000 }, (_, i) =>
      kind === "same" ? "equation" : `e${i}`,
    );
    let reads = 0;
    const index = new EnvMarkerIndex(names.map((name, i) => ({
      lineNo: i + 1,
      get text() {
        reads++;
        return "\\begin{" + name + "}";
      },
    })));
    for (const [i, name] of names.entries()) {
      if (index.endFor(name, i) !== i) throw new Error(`Unexpected match at line ${i + 1}`);
    }
    expect(reads).toBe(names.length);
  });

  it("converts thousands of unmatched same-name begins without blowing up", () => {
    // All the SAME env name — the worst case for the old O(k·n) forward scan.
    // Use a NON-math env so each unmatched opener is reported (and kept verbatim).
    const k = 8000;
    const tex = Array.from({ length: k }, () => "\\begin{tabular}").join("\n");
    const { typst, unconverted } = latexToTypst(tex);
    expect(typst).toBeTypeOf("string");
    // Each unmatched opener is treated as its own one-line (unconverted) env.
    expect(unconverted.length).toBe(k);
  });

  it("converts thousands of unmatched distinct-name begins independently", () => {
    const names = Array.from({ length: 4000 }, (_, i) => "\\begin{e" + i + "}");
    const { typst, unconverted } = latexToTypst(names.join("\n"));
    expect(typst).toBeTypeOf("string");
    expect(unconverted).toHaveLength(names.length);
  });

  it("a valid matched environment still converts identically", () => {
    // Byte-for-byte guard: the memo must not change valid-input output.
    const { typst } = latexToTypst("\\begin{itemize}\n\\item one\n\\item two\n\\end{itemize}");
    expect(typst).toBe("- one\n- two");
  });

  it("nested distinct envs resolve their ends correctly (global /g extraction)", () => {
    // A `theorem` env wrapping a `verbatim` env: the global marker scan must index
    // BOTH names so the opener pairs with the OUTER `\end{theorem}`, not the inner
    // `\end{verbatim}` — exactly as the forward scan did.
    const tex =
      "\\begin{theorem}\n\\begin{verbatim}\ncode\n\\end{verbatim}\ntext\n\\end{theorem}";
    const { typst } = latexToTypst(tex);
    // `theorem` is unknown → the whole block (through \end{theorem}) is kept
    // verbatim as comments, proving the outer end was found.
    expect(typst).toContain("// \\begin{theorem}");
    expect(typst).toContain("// \\end{theorem}");
    expect(typst).toContain("// \\begin{verbatim}");
  });

  it("nested same-name environments pair innermost-first (matches forward scan)", () => {
    const tex = "\\begin{equation}\n\\begin{equation}\nx\n\\end{equation}\n\\end{equation}";
    const { typst } = latexToTypst(tex);
    // Outer equation env wraps the whole block as a single `$ … $` (math env).
    expect(typst.startsWith("$ ")).toBe(true);
    expect(typst.endsWith(" $")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #22.2 SEC-22.2-8: generated Typst output is escaped
// ---------------------------------------------------------------------------
describe("escapeTypstString / escapeTypstComment (SEC-22.2-8)", () => {
  it("escapes quotes and backslashes for string literals", () => {
    expect(escapeTypstString('a"b')).toBe('a\\"b');
    expect(escapeTypstString("a\\b")).toBe("a\\\\b");
    // Backslash escaped BEFORE quote so an injected `\"` does not double-escape.
    expect(escapeTypstString('\\"')).toBe('\\\\\\"');
  });

  it("is a no-op for strings with no special characters", () => {
    expect(escapeTypstString("/figures/diagram.typ")).toBe("/figures/diagram.typ");
  });

  it("neutralizes block-comment delimiters", () => {
    expect(escapeTypstComment("end */ #panic()")).toBe("end * / #panic()");
    expect(escapeTypstComment("/* nested")).toBe("/ * nested");
  });

  it("is a no-op for comment bodies with no delimiter", () => {
    expect(escapeTypstComment("smith2020")).toBe("smith2020");
  });

  it("a hostile cite arg cannot break out of the TODO comment", () => {
    const { typst } = latexToTypst("\\cite{a */ #read(\"/etc/passwd\")}");
    // The injected `*/` is neutralized — no comment-closing `*/` precedes the payload.
    const marker = typst.slice(typst.indexOf("/* TODO"));
    expect(marker.indexOf("*/")).toBe(marker.lastIndexOf("*/")); // exactly one close
    expect(marker.includes("* /")).toBe(true); // the injected one was neutralized
  });
});

describe("latexToTypst — text around environment markers", () => {
  const typst = (tex: string): string => latexToTypst(tex).typst;

  it("keeps a one-line list and the text on either side of it", () => {
    expect(
      typst("Before \\begin{itemize}\\item a\\item b\\end{itemize} tail"),
    ).toBe("Before \n- a\n- b\ntail");
    expect(
      typst("\\begin{itemize}\n\\item a\n\\item b \\end{itemize} tail"),
    ).toBe("- a\n- b\ntail");
    expect(typst("\\begin{verbatim}a\nb\\end{verbatim} tail")).toBe(
      "```\na\nb\n```\ntail",
    );
    expect(typst("\\begin{tabular}{l}a\\end{tabular} tail")).toBe(
      "// \\begin{tabular}{l}a\\end{tabular}\ntail",
    );
  });

  it("leaves markers alone in a macro definition, in \\verb and in a comment", () => {
    const { typst: out, unconverted } = latexToTypst(
      "\\newcommand{\\be}{\\begin{equation}}\n\\verb|\\begin{itemize}|\n% \\begin{center}\ntext",
    );
    expect(out).toContain("text");
    expect(out).not.toContain("#align");
    expect(unconverted.every((u) => u.kind === "unknown-command")).toBe(true);
  });

  it("reports an environment that never closes and converts what follows", () => {
    const { typst: out, unconverted } = latexToTypst(
      "\\begin{verbatim}\n\\emph{a}",
    );
    expect(out).toBe("// \\begin{verbatim}\n_a_");
    expect(unconverted).toEqual([
      { kind: "environment", line: 1, snippet: "\\begin{verbatim}" },
    ]);
  });
});

describe("latexToTypst — wrapped source lines", () => {
  it("converts math and emphasis that cross a line break", () => {
    expect(
      latexToTypst("the value $a +\nb$ and \\emph{this is % note\nwrapped}")
        .typst,
    ).toBe("the value $a +\nb$ and _this is \nwrapped_");
    // A percent sign in an address is no comment, and a comment line ends nothing.
    expect(
      latexToTypst("\\emph{a\n% {note}\nb} \\url{x%20y} end").typst,
    ).toMatch(/^_a\nb_ .*x%20y.* end$/);
  });

  it("reports the source line of each construct in a paragraph", () => {
    const { unconverted } = latexToTypst(
      "one\n% two\n\\emph{three\n\\todo{x}} $a$\n\\cite{k}",
    );
    expect(unconverted.map((u) => [u.kind, u.line])).toEqual([
      ["unknown-command", 4],
      ["cite", 5],
    ]);
    expect(latexToTypst("a\n$b\n\\alpha$", { math: true }).unconverted).toEqual(
      [{ kind: "untranslated-math", line: 3, snippet: "\\alpha" }],
    );
  });

  it("ends a paragraph at a blank line", () => {
    expect(latexToTypst("costs $5\n\nand $6").typst).toBe(
      "costs \\$5\n\nand \\$6",
    );
  });
});

describe("latexToTypst — title block", () => {
  const paper = (body: string): string =>
    `\\documentclass{book}\n\\title{My\n  Title}\n\\author{Ann}\n\\begin{document}\n${body}\n\\end{document}`;

  it("prints the title and author where \\maketitle stands", () => {
    expect(latexToTypst(paper("\\maketitle\nHi")).typst).toBe(
      '#set document(title: [My Title], author: ("Ann",))\n#align(center)[\n' +
        '  #text(size: 1.5em, weight: "bold")[My Title]\n\n  Ann\n]\nHi',
    );
  });

  it("keeps the end of a title, name or caption from escaping its bracket", () => {
    const { typst } = latexToTypst(
      "\\title{Left // right \\\\}\n\\author{Ann}\n\\begin{document}\n\\maketitle\n" +
        "\\begin{figure}\\includegraphics{a}\\caption{Dots\\ }\\end{figure}\n\\end{document}",
    );
    expect(typst).toContain("title: [Left \\// right \\ ]");
    expect(typst).toContain("caption: [Dots\\ ]");
  });

  it("keeps slashes that are no web address, and math delimiters in a sentence", () => {
    expect(latexToTypst("a // b, https://x.org/a//b").typst).toBe(
      "a \\// b, https://x.org/a//b",
    );
    expect(latexToTypst("so \\[ a \\] holds").typst).toBe(
      "so \\\\\\[ a \\\\\\] holds",
    );
  });

  it("reports them when nothing prints them", () => {
    const { typst, unconverted } = latexToTypst(paper("Hi"));
    expect(typst).toBe("Hi");
    expect(unconverted.map((u) => [u.line, u.snippet])).toEqual([
      [1, "documentclass: book"],
      [2, "title: My Title"],
      [4, "author: Ann"],
    ]);
  });
});

describe("latexToTypst — prose environments, nested lists and listings", () => {
  const env = (name: string, body: string): string =>
    `\\begin{${name}}\n${body}\n\\end{${name}}`;

  it.each([
    [
      "abstract",
      "#heading(numbering: none, outlined: false)[Abstract]\n\nA _b_",
    ],
    ["quote", "#quote(block: true)[\nA _b_\n]"],
    ["quotation", "#quote(block: true)[\nA _b_\n]"],
    ["center", "#align(center)[\nA _b_\n]"],
    ["flushleft", "#align(left)[\nA _b_\n]"],
    ["flushright", "#align(right)[\nA _b_\n]"],
  ])("converts the text of %s", (name, expected) => {
    expect(latexToTypst(env(name, "A \\emph{b}"))).toEqual({
      typst: expected,
      unconverted: [],
    });
  });

  it("keeps a bracket in the text from closing the block around it", () => {
    expect(latexToTypst(env("quote", 'a] #read("x")')).typst).toBe(
      '#quote(block: true)[\na\\] \\#read("x")\n]',
    );
  });

  it("nests a list and a listing under their item", () => {
    const inner = env("enumerate", "\\item x\n\\item y");
    expect(
      latexToTypst(env("itemize", `\\item a\n${inner}\n\\item b`)),
    ).toEqual({
      typst: "- a\n  + x\n  + y\n- b",
      unconverted: [],
    });
    expect(
      latexToTypst(
        env("itemize", `\\item a\n${env("verbatim", "x\n  \\item")}`),
      ).typst,
    ).toBe("- a\n  ```\n  x\n    \\item\n  ```");
  });

  it("bounds hostile nesting and reports what it did not enter", () => {
    const { typst, unconverted } = latexToTypst(
      "\\begin{center}".repeat(5000) + "x" + "\\end{center}".repeat(5000),
    );
    expect(typst).toContain("x");
    expect(unconverted).toHaveLength(1);
  });

  it("keeps the language of listings", () => {
    expect(
      latexToTypst(
        "\\begin{lstlisting}[language=Python, caption={A [b]}]\nx\n\\end{lstlisting}",
      ).typst,
    ).toBe("```python\nx\n```");
    expect(
      latexToTypst("\\begin{minted}[linenos]{python}\nx\n\\end{minted}").typst,
    ).toBe("```python\nx\n```");
    expect(latexToTypst("\\begin{minted}{a b}\nx\n\\end{minted}").typst).toBe(
      "```\nx\n```",
    );
  });
});

describe("latexToTypst — figure details", () => {
  const figure = (options: string, rest = "", star = ""): string =>
    `\\begin{figure${star}}\n\\includegraphics${options}{a.png}\n${rest}\\end{figure${star}}`;

  it("keeps a caption that runs over several lines", () => {
    expect(
      latexToTypst(figure("", "\\caption{Hi there % note\n  more words}\n"))
        .typst,
    ).toBe('#figure(\n  image("a.png"),\n  caption: [Hi there more words],\n)');
  });

  it("spans both columns for a starred float", () => {
    expect(
      latexToTypst(figure("", "\\caption{C}\\label{fig:a}\n", "*")).typst,
    ).toBe(
      '#figure(\n  image("a.png"),\n  caption: [C],\n  scope: "parent",\n  placement: auto,\n) <fig:a>',
    );
  });

  it.each([
    ["[width=0.5\\textwidth]", ", width: 50%"],
    ["[width=\\linewidth]", ", width: 100%"],
    ["[width = .33\\columnwidth]", ", width: 33%"],
    ["[width=7.5cm]", ", width: 7.5cm"],
    ["[width=cm]", ""],
  ])("reads the width in %s", (options, expected) => {
    expect(latexToTypst(figure(options)).typst).toContain(
      `image("a.png"${expected})`,
    );
  });

  it("does not measure a share of the page against a grid cell", () => {
    const { typst, unconverted } = latexToTypst(
      figure("[width=0.4\\textwidth]", "\\includegraphics[width=3cm]{b.png}\n"),
    );
    expect(typst).toContain(
      'grid(columns: 2, image("a.png"), image("b.png", width: 3cm))',
    );
    expect(unconverted.map((u) => u.snippet)).toEqual([
      "\\includegraphics[width=0.4\\textwidth]",
    ]);
  });
});

describe("latexToTypst — ordinary text of a paper", () => {
  const convert = (tex: string): string => {
    const { typst, unconverted } = latexToTypst(tex);
    expect(unconverted).toEqual([]);
    return typst;
  };

  it("writes accented and special letters", () => {
    expect(
      convert(
        String.raw`Schr\"odinger, Poincar\'e, Fran\c{c}ois, caf\'{e}, \u{g}, {\"o}l, Stra\ss e, \O{}re`,
      ),
    ).toBe("Schrödinger, Poincaré, François, café, ğ, öl, Straße, Øre");
  });

  it("reports an accent it cannot write, without breaking the document", () => {
    const { typst, unconverted } = latexToTypst(
      String.raw`\u{q} \foo{\u{g} a\_b \#set}`,
    );
    // In Typst `\u{` opens a Unicode escape, which accepts only a code point.
    expect(typst).toBe(String.raw`\\u{q} \foo{\\u{g} a\_b \#set}`);
    expect(unconverted).toHaveLength(2);
  });

  it("turns TeX quotation marks into quotes", () => {
    expect(convert("``hello'' and `hi', don't")).toBe(
      `"hello" and 'hi', don't`,
    );
  });

  it("does not split a paragraph at a comment line", () => {
    expect(convert("First line\n% note\nsecond line")).toBe(
      "First line\nsecond line",
    );
  });

  it("marks a part of a word with the call form", () => {
    expect(
      convert(
        String.raw`\textbf{P}rincipal \textbf{P}\'etat a\emph{b}(c) H\textbf{T}; \textbf{x}(y)`,
      ),
    ).toBe("#strong[P]rincipal #strong[P]état a#emph[b];(c) H#strong[T];; *x*(y)");
  });

  it("keeps bold text apart from a slash, a marker comment or a web address", () => {
    // `*/` ends a comment in Typst, and an address takes a star that follows it.
    expect(convert(String.raw`\textbf{yes}/no \textbf{/usr/bin} \textbf{and/} or`)).toBe(
      "#strong[yes]/no #strong[/usr/bin] #strong[and/] or",
    );
    expect(latexToTypst(String.raw`\textbf{Smith}\cite{x} \textbf{\ref{y}}`).typst).toBe(
      "#strong[Smith]/* TODO cite: x */ #strong[/* TODO ref: y */]",
    );
    expect(convert(String.raw`\textbf{https://x.org} \emph{see https://x.org} \textbf{T}\LaTeX`)).toBe(
      "#strong[https://x.org] #emph[see https://x.org] #strong[T]LaTeX",
    );
  });

  it("keeps two slashes outside a web address as text", () => {
    expect(convert("a // b /* c */ https://x.org")).toBe(
      String.raw`a \// b /\* c \*/ https://x.org`,
    );
  });

  it("converts links and footnotes", () => {
    expect(
      convert(
        String.raw`\url{https://x.org/a\_b%20c\#d} \href{https://y.org} {the \emph{site}}; now\footnote{A \textbf{note}.}`,
      ),
    ).toBe(
      '#link("https://x.org/a_b%20c#d") #link("https://y.org")[the _site_];; now#footnote[A *note*.]',
    );
    expect(convert(String.raw`\url{a"b}`)).toBe(String.raw`#link("a\"b")`);
  });

  it("drops layout commands and writes the common text ones", () => {
    expect(
      convert("\\noindent Start \\ldots{} \\LaTeX\\ is \\TeX{}nical \\copyright{} x\n\\bigskip\ny"),
    ).toBe("Start ... LaTeX is TeXnical © x\n\ny");
    expect(convert("\\today")).toMatch(/^#datetime\.today\(\)/);
    expect(convert("\\noindent 1. First\n\\bigskip - x")).toBe("1\\. First\n \\- x");
    expect(convert("a \\newpage{} b")).toBe("a \n#pagebreak()\nb");
  });

  it("reports a page break inside a container, where Typst refuses it", () => {
    const { typst, unconverted } = latexToTypst(
      "\\begin{itemize}\n\\item a\n\\newpage\n\\end{itemize}",
    );
    expect(typst).not.toContain("pagebreak");
    expect(unconverted.map((u) => u.snippet)).toEqual(["\\newpage"]);
  });
});

describe("latexToTypst — headings of longer documents", () => {
  it("attaches a label written on a line below its heading", () => {
    expect(
      latexToTypst("\\section{Intro}\n\n% c\n\\label{sec:intro}\nText").typst,
    ).toBe("= Intro <sec:intro>\nText");
  });

  it("moves sections below the chapters", () => {
    expect(
      latexToTypst(
        "\\chapter{One}\\label{ch}\n\\section{Sec}\n\\subsubsection*{Deep}\n\\chapter*[S]{Two}",
      ),
    ).toEqual({
      typst: "= One <ch>\n== Sec\n==== Deep\n= Two",
      unconverted: [],
    });
  });

  it("starts a paragraph with its run-in title", () => {
    expect(latexToTypst("Text\n\\paragraph{Aim.}We say").typst).toBe(
      "Text\n\n*Aim.* We say",
    );
  });
});

describe("latexToTypst — start of a line", () => {
  it("escapes text that Typst would read as a heading, a term or a list", () => {
    const body = "= a\n/ b\n- c\n+ d\n1. e = f - g\n\n\\begin{itemize}\n\\item - x\n\\end{itemize}";
    expect(latexToTypst(body).typst).toBe("\\= a\n\\/ b\n\\- c\n\\+ d\n1\\. e = f - g\n\n- \\- x");
  });

  it("does not let a slash and bold text open a comment", () => {
    expect(latexToTypst("and/\\textbf{or} x").typst).toBe("and\\/*or* x");
  });
});
