# Export a journal manuscript

Open **Export → LaTeX manuscript** or search for **Export LaTeX**. Choose
IEEE Transactions, Elsevier or APS Physical Review Letters, or select **Use a
.tex file**. Choose **Prepare LaTeX**, review the notes and preview, then
**Download ZIP**. If the project changes, prepare it again.

The browser converts the main Typst file and its literal local includes.
Your project stays unchanged. The ZIP contains editable `main.tex`, referenced
PNG/JPEG/PDF files and BibTeX databases under generated names, plus
`review.txt` when needed. Each referenced database is copied in full.
Check for private entries before sharing. Only compile trusted templates
and bibliographies. Install the class and supply any custom style files beside
`main.tex` or in your TeX distribution. Use a LaTeX build tool with BibTeX
support, for example `latexmk -pdf main.tex`.

## Bring a template

For an unmarked `IEEEtran`, `elsarticle` or `revtex4-2` example, Accapo preserves
the class options and preamble and replaces the **entire document body**,
including sample authors and references. Check the preamble for publisher
examples such as a journal name. Use markers to retain specific material.

For other classes, add exactly one `{{body}}` inside the document. Put
`\\documentclass`, `\\begin{document}` and `\\end{document}` on separate lines.
The other fields are optional. If you omit `{{bibliography}}`, the generated
BibTeX commands follow the manuscript body. Remove competing bibliography
commands. The exporter loads amsmath, amssymb and graphicx.

```tex
\\documentclass{article}
\\title{ {{title}} }
\\author{ {{author}} \\thanks{ {{affiliation}} } }
\\begin{document}
\\maketitle
\\begin{abstract}
{{abstract}}
\\end{abstract}
{{body}}
{{bibliography}}
\\end{document}
```

Title and author come from literal `#set document(title: "…", author: "…")`
or the Article starter's `#show: article.with(...)`, which can also provide
affiliation and abstract. Headings become sections. The converter handles
common emphasis, lists, equations, simple tables, figures, labels and citations.
Use a literal `#bibliography("papers.bib")`. Check equation numbering, citation
keys, special characters, table widths, figures and author layout in the PDF.

Typst code, packages and custom show rules are not evaluated. Unsupported
expressions may appear as literal text. Styling, complex math, raw block layout,
dynamic content and non-BibTeX references may require manual work. Conversion
is local and limited to a 1 MiB template, about two million expanded source
characters, 32 include levels and 64 MiB of archive contents.

## Reproduce the journal tests

Run `pnpm exec vitest run apps/web/src/latex` for offline conversion tests.
For the optional integration tests, obtain the publisher samples from
[IEEEtran](https://ctan.org/pkg/ieeetran),
[elsarticle](https://ctan.org/pkg/elsarticle) and
[REVTeX](https://ctan.org/pkg/revtex). From the repository root with the
three CTAN archives in the current directory, run the following commands
with Tectonic and Poppler's pdftotext installed.

```sh
export GALLEY_JOURNAL_DIR="$PWD/.ci-results/tex"
mkdir -p "$GALLEY_JOURNAL_DIR"
unzip -p IEEEtran.zip IEEEtran/bare_jrnl.tex > "$GALLEY_JOURNAL_DIR/IEEEtran.tex"
unzip -p elsarticle.zip elsarticle/elsarticle-template-num.tex > "$GALLEY_JOURNAL_DIR/elsarticle.tex"
unzip -p revtex.zip revtex/sample/aps/apstemplate.tex > "$GALLEY_JOURNAL_DIR/revtex4-2.tex"
pnpm exec vitest run apps/web/src/latex
```

The test exports the Article starter with a citation through all three
presets and all three supplied files. It extracts each ZIP, compiles it
with Tectonic in untrusted mode and checks the title, a table value and the
cited author in the PDF text. The six archives, sources, logs and PDFs stay
under `GALLEY_JOURNAL_DIR` for visual inspection.
