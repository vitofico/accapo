import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  emptyWorkbench,
  type ReviewerItem,
  type WorkbenchFile,
} from "./document-workbench.js";
import {
  datasetImpact,
  evidenceCandidate,
  evidenceEdition,
  pdfDigest,
} from "./review-evidence.js";
import {
  comparePassages,
  revisionResponse,
  sourceFiles,
  type Revision,
} from "./revision-links.js";

const targetPath = "/main.typ";
const sourcePath = "/data.json";
const review: ReviewerItem = {
  id: "r",
  comment: "confidential note",
  targetPath,
  passage: "original",
  revision: "replacement",
  response: "Thank you.",
  state: "addressed",
};
const pdf = (id: string) => new TextEncoder().encode("%PDF-1.6\n" + id);

it("distinguishes altered selectors from unrelated edits across thirty linked claims without writing prose", () => {
  const values = Array.from({ length: 30 }, (_, i) => i);
  const sourceVersion = JSON.stringify(values);
  const bindings = values.map((n) => ({
    id: "b" + n,
    name: "name" + n,
    sourcePath,
    sourceVersion,
    selector: String(n),
    value: String(n),
    targetPath,
    passage: "Value " + n + ".",
  }));
  const text = bindings.map((b) => b.passage).join("\n") + "\nValue 7.";
  values[4] = 200;
  values[7] = 304;
  const files = [
    { fileId: "f", path: targetPath, text },
    { fileId: "s", path: sourcePath, text: JSON.stringify(values) },
  ];
  const evidence = [
    {
      id: "e",
      targetPath,
      sourcePath,
      sourceVersion,
      passage: "Value 4.",
      excerpt: "4",
      reviewed: false,
    },
  ];
  const data = {
    ...emptyWorkbench(),
    bindings,
    evidence,
    reviews: [
      review,
      {
        ...review,
        id: "o",
        state: "open" as const,
        passage: "Value 4.\nValue 5.",
      },
    ],
  };
  const before = JSON.stringify([data, files]);
  const rows = datasetImpact(data, files);
  expect(
    rows.filter((r) => r.status === "Value changed").map((r) => r.binding.id),
  ).toEqual(["b4", "b7"]);
  expect(rows.filter((r) => r.status === "Unrelated change")).toHaveLength(28);
  expect(rows[4]).toMatchObject({
    value: "200",
    evidence: ["e"],
    reviews: ["o"],
    range: { from: text.indexOf("Value 4.") },
  });
  expect(rows[7]?.range).toBeNull();
  expect(JSON.stringify([data, files])).toBe(before);
  expect(datasetImpact(data, [files[0]!])[4]?.status).toBe("Unavailable");
});

describe("evidence companion", () => {
  const sourceVersion =
    "Private preamble\npublic </blockquote> & excerpt\nnot for publication";
  const entry = {
    id: "e",
    sourcePath,
    sourceVersion,
    targetPath,
    passage: "public claim",
    excerpt: "public </blockquote> & excerpt",
    reviewed: true,
  };
  const files: WorkbenchFile[] = [
    { fileId: "t", path: targetPath, text: "public claim. Private claim." },
    { fileId: "s", path: sourcePath, text: sourceVersion },
  ];
  const data = {
    ...emptyWorkbench(),
    evidence: [
      entry,
      {
        ...entry,
        id: "private",
        passage: "Private claim",
        excerpt: "not for publication",
      },
    ],
    reviews: [review],
  };
  const approvals = new Map([["e", evidenceCandidate(entry, files)!]]);
  it("round trips only approved escaped excerpts and checks a different local PDF as a mismatch", async () => {
    const digest = await pdfDigest(pdf("a"));
    const html = await evidenceEdition(digest, data, files, approvals);
    expect(html).toContain("public &lt;/blockquote&gt; &amp; excerpt");
    expect(html).toContain("/data.json · line 2");
    expect(html).not.toMatch(
      /Private|not for publication|confidential|verified/i,
    );
    const input = {
      files: [{ size: 10, arrayBuffer: async () => pdf("a") }],
      onchange: async () => {},
    };
    const nodes = {
      digest: { textContent: html.match(/id="digest">(\w+)/)![1] },
      pdf: input,
      status: { textContent: "" },
    };
    runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)![1]!, {
      crypto,
      document: { getElementById: (id: keyof typeof nodes) => nodes[id] },
    });
    await input.onchange();
    expect(nodes.status.textContent).toBe("PDF matches");
    input.files = [{ size: 10, arrayBuffer: async () => pdf("b") }];
    await input.onchange();
    expect(nodes.status.textContent).toBe("PDF mismatch");
  });
  it("refuses stale, unreviewed, changed or non-unique approvals", async () => {
    const digest = await pdfDigest(pdf("a"));
    expect(evidenceCandidate({ ...entry, reviewed: false }, files)).toBeNull();
    expect(
      evidenceCandidate({ ...entry, sourceAnchor: "bad" }, files, () => null),
    ).toBeNull();
    expect(
      evidenceCandidate({ ...entry, excerpt: "not there" }, files),
    ).toBeNull();
    await expect(
      evidenceEdition(
        digest,
        data,
        [files[0]!, { ...files[1]!, text: sourceVersion + "!" }],
        approvals,
      ),
    ).rejects.toThrow("changed");
    await expect(
      evidenceEdition(
        digest,
        data,
        [{ ...files[0]!, text: "public claim public claim" }, files[1]!],
        approvals,
      ),
    ).rejects.toThrow("changed");
    await expect(
      evidenceEdition(digest, data, files, new Map()),
    ).rejects.toThrow("approve");
    await expect(pdfDigest(new Uint8Array())).rejects.toThrow("PDF");
  });
});

describe("revision response", () => {
  const rev = (text: string, path = targetPath): Revision => ({
    name: "Version",
    files: [{ path, text }],
  });
  it("classifies exact, moved, absent, duplicate and revised passages conservatively", () => {
    const old = rev("original");
    const state = (next: Revision) =>
      comparePassages(old, next, "original", "replacement").state;
    expect(state(old)).toBe("Unchanged");
    expect(state(rev("original", "/other.typ"))).toBe("Moved");
    expect(state(rev("none"))).toMatch(/^Deleted/);
    expect(state(rev("original original"))).toBe("Ambiguous revision");
    expect(state(rev("replacement original"))).toBe("Ambiguous revision");
    expect(state(rev("replacement"))).toBe("Revised");
    expect(comparePassages(rev("aaa"), old, "aa", "original").state).toBe(
      "Ambiguous original",
    );
    expect(comparePassages(rev(""), old, "missing", "original").state).toBe(
      "Original not found",
    );
  });
  it("reads the earlier saved workbench when acceptance overwrote the passage, maps only the matching page and excludes notes", () => {
    const old = rev("= Private title\noriginal");
    old.files.push({
      path: ".galley/workbench.json",
      text: JSON.stringify({ ...emptyWorkbench(), reviews: [review] }),
    });
    const next = rev("= Title\nreplacement");
    const region = {
      filePath: targetPath,
      page: 2,
      start: { line: 2, column: 0 },
      end: { line: 2, column: 5 },
      rect: { x: 0, y: 0, width: 1, height: 1 },
    };
    next.map = {
      pages: [],
      entries: [region, { ...region, filePath: "/unrelated.typ", page: 1 }],
    };
    const items = [{ ...review, passage: "replacement" }];
    const letter = revisionResponse(items, old, next, false);
    expect(letter).toContain("Revised");
    expect(letter).toContain("source heading 1 · page 3");
    expect(letter).toContain("page unavailable");
    expect(letter).toContain("Thank you.");
    expect(letter).not.toMatch(/original|replacement|confidential|Private/);
    expect(revisionResponse(items, old, next, true)).toContain(
      "− original\n+ replacement",
    );
    next.map.entries.push({ ...region, page: 3 });
    expect(revisionResponse(items, old, next, true)).not.toContain("page 3");
  });
  it("ignores internal metadata and refuses ambiguous tree paths", () => {
    expect(
      sourceFiles([{ path: ".galley/private.typ", text: "hidden" }]),
    ).toEqual([]);
    expect(() =>
      sourceFiles([
        { path: "x.typ", text: "" },
        { path: "/x.typ", text: "" },
      ]),
    ).toThrow("Ambiguous");
  });
});
