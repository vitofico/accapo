import { describe, it, expect } from "vitest";
import { CollabProject } from "@galley/collab";
import { EditorState } from "@codemirror/state";
import { CompletionContext } from "@codemirror/autocomplete";
import { PDFDocument } from "pdf-lib";
import {
  commitMoves,
  linkedLibrary,
  literalReferences,
  planMoves,
} from "./writing-paths.js";
import {
  captureInsertion,
  insertionRange,
  literalImages,
  placeSnippet,
  withAlt,
} from "./writing-insert.js";
import {
  appendEntries,
  bibliographyTarget,
  matchWork,
  mergeReviewed,
  planImport,
  removedUses,
} from "./writing-citations.js";
import { previewDedup } from "./components/CitationPanel.js";
import { importLibrary } from "./components/citation-library.js";
import { parseBibtex } from "@galley/agent";
import { EditorSessions } from "./editor-session.js";
import { decodeData, tableSource } from "./components/DataInsert.js";
import {
  completeMath,
  labelTargets,
  mathScope,
} from "./components/writing-completion.js";
import { editorialMarkers } from "./render-preflight.js";
import { DEFAULT_SUBMISSION_PROFILE, inspectPdf } from "./pdf-submission.js";
import { inspectPdfInWorker } from "./pdf-inspect-client.js";
const author = { kind: "human", userId: "tester" } as const;
function fixture() {
  const p = new CollabProject();
  const main = p.create("/main.typ", '#include "chapter/paper.typ"', author);
  p.setMain(main, author);
  const other = p.create("/a.bib", "untouched", author);
  const bib = p.create(
    "/b.bib",
    "@article{first, title={Example}, doi={10.1234/one}}\n@article{second, title={Example}, doi={10.1234/one}}",
    author,
  );
  const chapter = p.create(
    "/chapter/paper.typ",
    '#bibliography("../b.bib")',
    author,
  );
  return { p, main, other, bib, chapter };
}
describe("reviewed bibliographies", () => {
  it("addresses the linked file, merges only reviewed bytes, and permits one undo", () => {
    const { p, main, other, bib } = fixture(),
      sessions = new EditorSessions();
    const base = p.getFile(bib)!;
    expect(
      bibliographyTarget(p.snapshot().files, main, "").target?.fileId,
    ).toBe(bib);
    const preview = previewDedup(base.text);
    expect(mergeReviewed(p, sessions, base, preview)).toBe(true);
    expect(p.getFile(bib)?.text).not.toContain("second");
    expect(p.getFile(other)?.text).toBe("untouched");
    sessions.get(p.fileText(bib)!).undo.undo();
    expect(p.getFile(bib)?.text).toBe(base.text);
    p.transactFile(bib, (t) => t.insert(0, "% more\n"), author);
    expect(mergeReviewed(p, sessions, base, preview)).toBe(false);
    p.delete(bib, author);
    expect(mergeReviewed(p, sessions, base, preview)).toBe(false);
    sessions.destroy();
    p.destroy();
  });
  it("imports a library in one update and one undo step, and names a taken key", () => {
    const { p, bib } = fixture();
    const sessions = new EditorSessions();
    const before = p.getFile(bib)!;
    const rows = importLibrary({
      text: Array.from(
        { length: 50 },
        (_, i) =>
          `@article{k${i}, title={Work ${i}}, author={Author${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}, A}, year={2020}, doi={10.5/${i}}}`,
      ).join("\n"),
    }).entries;
    const taken = rows[3]!;
    const library = [
      ...parseBibtex(before.text),
      { key: taken.key, type: "article", title: "Another work" },
      { ...rows[4]!.entry, key: "own-key" },
    ];
    // The same work twice in one import is written once.
    const plan = planImport(library, [...rows, rows[0]!]);
    expect(plan.taken).toEqual([taken]);
    expect(plan.present).toEqual([rows[4], rows[0]]);
    expect(plan.new).toHaveLength(48);

    const text = p.fileText(bib)!;
    p.transactFile(bib, (t) => t.insert(0, "% mine\n"), author);
    sessions.get(text);
    text.insert(0, "% typed\n");
    const typed = p.getFile(bib)!.text;
    let updates = 0;
    p.doc.on("update", () => updates++);
    appendEntries(p, sessions, before, before.path, plan.new, author);
    expect(updates).toBe(1);
    expect(parseBibtex(p.getFile(bib)!.text)).toHaveLength(50);
    text.insert(0, "% later\n");
    sessions.get(text).undo.undo();
    expect(parseBibtex(p.getFile(bib)!.text)).toHaveLength(50);
    sessions.get(text).undo.undo();
    expect(p.getFile(bib)!.text).toBe(typed);
    sessions.destroy();
    p.destroy();
  });
  it("blocks removing a cited key in a sibling", () => {
    const { p, chapter, bib } = fixture();
    const base = p.getFile(bib)!;
    p.transactFile(chapter, (t) => t.insert(0, "See @second.\n"), author);
    const preview = previewDedup(base.text);
    expect(removedUses(p.snapshot().files, preview)).toMatchObject([
      { fileId: chapter, key: "second", offset: 4 },
    ]);
    expect(mergeReviewed(p, new EditorSessions(), base, preview)).toBe(false);
    p.destroy();
  });
  it("does not mistake author-year collisions for DOI identity or resolve dynamic paths", () => {
    const entry = {
      key: "custom",
      type: "article",
      year: "2025",
      title: "A",
      doi: "10.123/a",
    };
    expect(matchWork([entry], { ...entry, doi: "10.123/b" })).toEqual({
      same: undefined,
      similar: undefined,
    });
    expect(
      matchWork([entry], {
        ...entry,
        key: "smith2025",
        doi: "https://doi.org/10.123/A",
      }).same?.key,
    ).toBe("custom");
    expect(bibliographyTarget([], null, "").declare).toBe(
      '#bibliography("/refs.bib")',
    );
    expect(
      linkedLibrary(
        [{ fileId: "id", path: "/a.typ", text: "#bibliography(path)" }],
        "id",
      ).dynamic,
    ).toBe(true);
  });
});
describe("writing actions", () => {
  it("leaves prose intact and creates a missing linked library", () => {
    const paper = {
      fileId: "id",
      path: "/a.typ",
      text: 'Please include "draft.typ". #block[image("text.png")]\n#figure(image("x.png"))\n#bibliography("missing.bib")',
    };
    const old = { fileId: "old", path: "/notes.bib", text: "" };
    expect(literalImages(paper.text).map((i) => i.name)).toEqual(["x.png"]);
    expect(literalReferences(paper).map((r) => r.path)).toEqual([
      "/x.png",
      "/missing.bib",
    ]);
    expect(bibliographyTarget([paper, old], "id", "")).toMatchObject({
      path: "/missing.bib",
      target: undefined,
      declare: "",
    });
  });
  it("moves mixed and binary-only paths while checking collisions and previewing link repairs", () => {
    const { p, chapter, main } = fixture();
    const hash = "a".repeat(64);
    const id = p.createBinary(
      "/chapter/fig.png",
      { type: "binary", hash, size: 10, mime: "image/png" },
      author,
    );
    p.transactFile(
      chapter,
      (t) =>
        t.insert(
          0,
          '// #image("fig.png")\n#image("fig.png")\n#image(computed)\n',
        ),
      author,
    );
    expect(() =>
      planMoves(p, [{ fileId: id, newPath: "/main.typ" }]),
    ).toThrow();
    const plan = planMoves(p, [
      { fileId: chapter, newPath: "/draft/part/paper.typ" },
      { fileId: id, newPath: "/draft/part/fig.png" },
    ]);
    expect(plan.changes).toHaveLength(2);
    expect(plan.manual).toEqual(["/chapter/paper.typ"]);
    commitMoves(p, plan, true, author);
    expect(p.getFile(main)?.text).toContain("draft/part/paper.typ");
    expect(p.getFile(chapter)?.text).toContain("../../b.bib");
    expect(p.snapshot().binaryFiles?.[0]).toMatchObject({
      hash,
      fileId: id,
      path: "/draft/part/fig.png",
    });
    commitMoves(
      p,
      planMoves(p, [{ fileId: id, newPath: "/images/new.png" }]),
      true,
      author,
    );
    expect(p.getFile(chapter)?.text).toContain(
      '// #image("fig.png")\n#image("../../images/new.png")',
    );
    p.destroy();
  });
  it("pins selections to the original live file and refuses a changed range", () => {
    const { p, main, chapter } = fixture();
    const target = captureInsertion(p, main, { from: 1, to: 8 });
    expect(insertionRange(p, chapter, target)).toBeNull();
    p.transactFile(main, (t) => t.insert(0, "AB"), author);
    expect(insertionRange(p, main, target)).toEqual({ from: 3, to: 10 });
    p.transactFile(main, (t) => t.delete(4, 1), author);
    expect(insertionRange(p, main, target)).toBeNull();
    expect(placeSnippet("see here. \n", { from: 4, to: 8 }, "@x", true)).toBe(
      "see @x. \n",
    );
    p.destroy();
  });
  it("preserves literal data and image descriptions", () => {
    const csv = 'Name,X,Y\n"a,b",,"#text()"';
    expect(decodeData("/a.csv", new TextEncoder().encode(csv))).toBe(csv);
    expect(() => decodeData("/b.json", new Uint8Array([0xff]))).toThrow();
    expect(tableSource(csv, "1.1:2.3", true, "right", "caption")).toContain(
      '#text("a,b")',
    );
    expect(tableSource(csv, "1.1:2.4", true, "right", "caption")).toBeNull();
    const text = '#image("a.png") #image("b.png") #image(path)';
    expect(literalImages(text)).toHaveLength(2);
    expect(withAlt(text, literalImages(text)[1]!.offset, 'a "b"')).toContain(
      '#image("a.png") #image("b.png", alt: "a \\"b\\"")',
    );
  });
  it("completes math only in math and keeps sibling locations", async () => {
    for (const prefix of [
      "// $a",
      '#let x = "$a',
      String.fromCharCode(96) + "$a",
    ])
      expect(mathScope(prefix)).toBe("skip");
    const state = EditorState.create({ doc: "$fra" });
    const result = await completeMath(new CompletionContext(state, 4, false));
    expect(result?.options.map((x) => x.label)).toEqual(
      expect.arrayContaining(["frac", "mat"]),
    );
    expect(
      labelTargets(
        ["a", "b"].map((x) => ({
          path: "/" + x + ".typ",
          fileId: x,
          text: "= X <fig>",
        })),
      ).get("fig"),
    ).toHaveLength(2);
    expect(
      editorialMarkers("[[check\nthis]]\nTODO").map((m) => m.line),
    ).toEqual([1, 3]);
    expect(editorialMarkers("TODO and TODO").map((m) => m.from)).toEqual([
      0, 9,
    ]);
  });
  it("keeps the byte verdict independently and checks PDF author only when requested", async () => {
    const over = await inspectPdfInWorker(
      new Uint8Array(70 * 1024 * 1024),
      DEFAULT_SUBMISSION_PROFILE,
    );
    expect(over.checks).toContainEqual(
      expect.objectContaining({ name: "PDF file size", status: "failed" }),
    );
    const small = await inspectPdf(
      new Uint8Array([1]),
      DEFAULT_SUBMISSION_PROFILE,
    );
    expect(small.checks.map((c) => c.status)).toEqual([
      "unavailable",
      "passed",
    ]);
    const doc = await PDFDocument.create();
    doc.addPage();
    for (const name of ["", "Author"]) {
      doc.setAuthor(name);
      const bytes = await doc.save(),
        before = bytes.slice();
      const result = await inspectPdf(bytes, DEFAULT_SUBMISSION_PROFILE, true);
      expect(
        result.checks.find((c) => c.name === "PDF Author property")?.status,
      ).toBe(name ? "failed" : "passed");
      expect(bytes).toEqual(before);
    }
  });
});
