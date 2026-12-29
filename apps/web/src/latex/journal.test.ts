import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { unzipSync } from "fflate";
import article from "../templates/article/main.typ?raw";
import { archiveLatex } from "./archive.js";
import { prepareLatex } from "./export.js";

// Opt-in integration test. Only run with trusted publisher files.
const root = process.env.GALLEY_JOURNAL_DIR;
it.runIf(root).each(["IEEEtran", "elsarticle", "revtex4-2"] as const)(
  "compiles an Article ZIP using %s",
  async (journal) => {
    const template = readFileSync(join(root!, journal + ".tex"), "utf8");
    const text = article + '\n\nSee @smith.\n#bibliography("papers.bib")';
    const snapshot = {
      mainFileId: "main",
      duplicatePaths: [],
      files: [
        { path: "/main.typ", fileId: "main", text, deleted: false },
        {
          path: "/papers.bib",
          fileId: "refs",
          text: "@article{smith,author={Alex Smith},title={Iteration},journal={Example},year={2025},volume={3},pages={1--5}}",
          deleted: false,
        },
      ],
    };
    for (const [kind, input] of [
      ["sample", { tex: template }],
      ["preset", { journal }],
    ] as const) {
      const dir = join(root!, journal + "-" + kind);
      mkdirSync(dir, { recursive: true });
      const result = prepareLatex({ snapshot, template: input });
      expect(result.tex).toContain("\\section{Conclusion}");
      expect(result.tex).not.toContain("{{body}}");
      const archive = await archiveLatex(result, async () => undefined);
      writeFileSync(join(dir, "article.zip"), archive);
      for (const [name, bytes] of Object.entries(unzipSync(archive)))
        writeFileSync(join(dir, name), bytes);
      execFileSync("tectonic", ["--untrusted", "--keep-logs", "main.tex"], {
        cwd: dir,
        timeout: 180000,
      });
      const pdf = execFileSync("pdftotext", ["main.pdf", "-"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(pdf).toMatch(/Convergence/i);
      expect(pdf).toContain("0.037716");
      expect(pdf).toContain("Smith");
      expect(pdf).not.toContain("[?]");
    }
  },
  400000,
);
