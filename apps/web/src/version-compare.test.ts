import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { VersionedFile } from "@galley/shared";
import { VersionCompare } from "./components/VersionCompare.js";
import {
  compareVersionTrees,
  PROJECT_MANIFEST_PATHS,
  type VersionComparison,
  type VersionFileStatus,
} from "./version-compare.js";

const f = (path: string, text: string): VersionedFile => ({ path, text });

const statusOf = (cmp: VersionComparison, path: string): VersionFileStatus | undefined =>
  cmp.files.find((e) => e.path === path)?.status;

describe("compareVersionTrees", () => {
  it("classifies added / removed / modified / unchanged over the path union", () => {
    const base = [f("a.typ", "alpha"), f("b.typ", "beta"), f("c.typ", "gamma")];
    const other = [f("b.typ", "beta-2"), f("c.typ", "gamma"), f("d.typ", "delta")];
    const cmp = compareVersionTrees(base, other);

    expect(statusOf(cmp, "a.typ")).toBe("removed");
    expect(statusOf(cmp, "b.typ")).toBe("modified");
    expect(statusOf(cmp, "c.typ")).toBe("unchanged");
    expect(statusOf(cmp, "d.typ")).toBe("added");
  });

  it("attaches baseText/otherText per status (conditional, no undefined slots)", () => {
    const base = [f("only-base.typ", "B"), f("both.typ", "x")];
    const other = [f("only-other.typ", "O"), f("both.typ", "y")];
    const cmp = compareVersionTrees(base, other);

    const removed = cmp.files.find((e) => e.path === "only-base.typ")!;
    expect(removed.status).toBe("removed");
    expect(removed.baseText).toBe("B");
    expect("otherText" in removed).toBe(false);

    const added = cmp.files.find((e) => e.path === "only-other.typ")!;
    expect(added.status).toBe("added");
    expect(added.otherText).toBe("O");
    expect("baseText" in added).toBe(false);

    const modified = cmp.files.find((e) => e.path === "both.typ")!;
    expect(modified.status).toBe("modified");
    expect(modified.baseText).toBe("x");
    expect(modified.otherText).toBe("y");
  });

  it("includes both texts on an unchanged entry (still useful for rendering)", () => {
    const cmp = compareVersionTrees([f("a.typ", "same")], [f("a.typ", "same")]);
    const e = cmp.files[0]!;
    expect(e.status).toBe("unchanged");
    expect(e.baseText).toBe("same");
    expect(e.otherText).toBe("same");
  });

  it("sorts entries by path ascending (deterministic)", () => {
    const base = [f("z.typ", "1"), f("m.typ", "2"), f("a.typ", "3")];
    const other = [f("b.typ", "4"), f("a.typ", "3")];
    const cmp = compareVersionTrees(base, other);
    const paths = cmp.files.map((e) => e.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toEqual(["a.typ", "b.typ", "m.typ", "z.typ"]);
  });

  it("excludes the reserved manifest by default (both slash conventions)", () => {
    const base = [f(".galley/project.json", "{m1}"), f("a.typ", "x")];
    const other = [f("/.galley/project.json", "{m2}"), f("a.typ", "x")];
    const cmp = compareVersionTrees(base, other);
    const paths = cmp.files.map((e) => e.path);
    expect(paths).toEqual(["a.typ"]);
    expect(cmp.summary).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 1 });
  });

  it("includes the manifest when includeManifest: true", () => {
    const base = [f(".galley/project.json", "{m1}"), f("a.typ", "x")];
    const other = [f(".galley/project.json", "{m2}"), f("a.typ", "x")];
    const cmp = compareVersionTrees(base, other, { includeManifest: true });
    expect(statusOf(cmp, ".galley/project.json")).toBe("modified");
    expect(statusOf(cmp, "a.typ")).toBe("unchanged");
  });

  it("knows the manifest path constants", () => {
    expect(PROJECT_MANIFEST_PATHS).toContain(".galley/project.json");
    expect(PROJECT_MANIFEST_PATHS).toContain("/.galley/project.json");
  });

  it("handles two empty trees", () => {
    const cmp = compareVersionTrees([], []);
    expect(cmp.files).toEqual([]);
    expect(cmp.summary).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 0 });
  });

  it("handles one empty tree (all added / all removed)", () => {
    const allAdded = compareVersionTrees([], [f("a.typ", "x"), f("b.typ", "y")]);
    expect(allAdded.summary).toEqual({ added: 2, removed: 0, modified: 0, unchanged: 0 });

    const allRemoved = compareVersionTrees([f("a.typ", "x")], []);
    expect(allRemoved.summary).toEqual({ added: 0, removed: 1, modified: 0, unchanged: 0 });
  });

  it("reports correct summary counts on a mixed tree", () => {
    const base = [f("a.typ", "1"), f("b.typ", "2"), f("c.typ", "3")];
    const other = [f("a.typ", "1"), f("b.typ", "CHANGED"), f("d.typ", "4")];
    const cmp = compareVersionTrees(base, other);
    expect(cmp.summary).toEqual({ added: 1, removed: 1, modified: 1, unchanged: 1 });
    // summary counts equal the entry total
    const total = cmp.summary.added + cmp.summary.removed + cmp.summary.modified + cmp.summary.unchanged;
    expect(total).toBe(cmp.files.length);
  });

  it("treats identical trees as fully unchanged regardless of input order", () => {
    const base = [f("b.typ", "B"), f("a.typ", "A")];
    const other = [f("a.typ", "A"), f("b.typ", "B")];
    const cmp = compareVersionTrees(base, other);
    expect(cmp.summary).toEqual({ added: 0, removed: 0, modified: 0, unchanged: 2 });
  });

  it("does not mutate its inputs", () => {
    const base = [f("z.typ", "1"), f("a.typ", "2")];
    const other = [f("a.typ", "2")];
    const baseCopy = JSON.parse(JSON.stringify(base));
    compareVersionTrees(base, other);
    expect(base).toEqual(baseCopy);
  });
});

it("shows a small edit in a long file with a few lines around it", () => {
  const lines = Array.from({ length: 500 }, (_, i) => `line ${i}`);
  const base = lines.join("\n");
  lines[250] = "edited";
  const comparison = compareVersionTrees([f("a.typ", base)], [f("a.typ", lines.join("\n"))]);
  const html = renderToStaticMarkup(
    createElement(VersionCompare, { comparison, baseLabel: "Old", otherLabel: "New" }),
  );
  expect(html.match(/class="diff-(add|del|ctx)"/g)).toHaveLength(8); // 3 + removed + added + 3
  expect(html).toContain("1 lines added · 1 removed");
  expect(html).toContain("Show unchanged lines");
});

it("compares long files without holding the page, however different they are", () => {
  const html = (base: string[], other: string[]) =>
    renderToStaticMarkup(
      createElement(VersionCompare, {
        comparison: compareVersionTrees([f("a.bib", base.join("\n"))], [f("a.bib", other.join("\n"))]),
        baseLabel: "Old",
        otherLabel: "New",
      }),
    );
  const long = (word: string) => Array.from({ length: 20_000 }, (_, i) => `${word} ${i}`);
  const edited = long("line");
  edited[2] = "first edit";
  edited[19_990] = "last edit";
  const started = performance.now();
  expect(html(long("line"), edited)).toContain("2 lines added · 2 removed");
  const unrelated = html(long("old"), long("new"));
  expect(performance.now() - started).toBeLessThan(8_000);
  expect(unrelated).toContain("Too different to show line by line.");
  expect(unrelated).toContain("old 19999");
  expect(unrelated).toContain("new 19999");
});

it("compares complete-version figures by their paths without exposing the internal envelope", () => {
  const tree = (hash: string) => [{ path: ".galley/version.json", text: JSON.stringify({ schema: "accapo.version/v1", binaries: [{ path: "/figure.png", size: 12, mime: "image/png", hash }] }) }];
  const result = compareVersionTrees(tree("a"), tree("b"));
  expect(result.files).toHaveLength(1);
  expect(result.files[0]).toMatchObject({ path: "figure.png", status: "modified" });
});
