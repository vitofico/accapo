import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BLOB_MAX_TRANSFER_BYTES,
  CollabProject,
  type ProjectSnapshot,
} from "@galley/collab";
import { OrganizationDuplicates } from "./components/OrganizationDuplicates.js";
import {
  duplicateGroups,
  type DuplicateGroup,
} from "./organization-duplicates.js";

const author = { kind: "human", userId: "writer" } as const;
const asset = {
  type: "binary",
  hash: "a".repeat(64),
  size: 25,
  mime: "image/png",
} as const;

describe("duplicate groups", () => {
  it("uses exact text including line endings, whitespace and Unicode", () => {
    const project = new CollabProject();
    const original = "Résumé\n";
    project.create("/main.typ", original, author);
    project.create("/copy.txt", original, author);
    project.create("/d/copy.typ", original, author);
    project.create("/crlf.typ", "Résumé\r\n", author);
    project.create("/space.typ", "Résumé \n", author);
    project.create("/case.typ", original.toUpperCase(), author);
    project.create("/letters.typ", original.normalize("NFD"), author);
    const snapshot = project.snapshot();
    expect(duplicateGroups(snapshot)).toEqual([
      { kind: "text", paths: ["/copy.txt", "/d/copy.typ", "/main.typ"] },
    ]);
    expect(snapshot).toEqual(project.snapshot());
  });

  it("uses stored hash and size independently of file type and text keys", () => {
    const project = new CollabProject();
    project.createBinary("/photo.png", asset, author);
    project.createBinary(
      "/b/file",
      { ...asset, mime: "application/octet-stream" },
      author,
    );
    project.createBinary(
      "/c/photo.png",
      { ...asset, hash: "b".repeat(64) },
      author,
    );
    project.createBinary("/other.png", { ...asset, size: 24 }, author);
    project.create("/key.txt", `${asset.hash}:${asset.size}`, author);
    expect(duplicateGroups(project.snapshot())).toEqual([
      { kind: "binary", paths: ["/b/file", "/photo.png"] },
    ]);
  });

  it("ignores blank files, reserved or unsafe paths, tombstones and ambiguous paths across kinds", () => {
    const project = new CollabProject();
    for (const path of ["/a", "/b"]) project.create(path, " \n\t", author);
    for (const path of [
      "/main.typ",
      "/.galley/instructions",
      "/../file",
      "/conflict",
      "/deleted",
    ])
      project.create(path, "private", author);
    for (const path of ["/image.png", "/.galley/preview.png", "/conflict"])
      project.createBinary(path, asset, author);
    project.delete(project.create("/deleted", "private", author), author);
    project.deleteBinary(
      project.createBinary("/old.png", asset, author),
      author,
    );
    expect(duplicateGroups(project.snapshot())).toEqual([
      { kind: "text", paths: ["/deleted", "/main.typ"] },
    ]);
  });

  it.each([
    { hash: "unknown" },
    { hash: "F".repeat(64) },
    { size: 0 },
    { size: 0.1 },
    { size: -1 },
    { size: BLOB_MAX_TRANSFER_BYTES + 1 },
    { mime: "x".repeat(256) },
  ])("excludes invalid or empty asset pointers %o", (invalid) => {
    const snapshot: ProjectSnapshot = {
      files: [],
      mainFileId: null,
      duplicatePaths: [],
      binaryFiles: ["/a", "/b"].map((path) => ({
        ...asset,
        ...invalid,
        deleted: false,
        fileId: path,
        path,
      })),
    };
    expect(duplicateGroups(snapshot)).toEqual([]);
  });
});

describe("duplicate report", () => {
  const html = (groups: DuplicateGroup[]) =>
    renderToStaticMarkup(createElement(OrganizationDuplicates, { groups }));
  it("shows paths safely without destructive actions", () => {
    expect(html([])).toContain("No exact duplicates found.");
    const report = html([{ kind: "binary", paths: ["/a.png", "/<img>.png"] }]);
    expect(report).toContain("Duplicate files (1 group)");
    expect(report).toContain("/&lt;img&gt;.png");
    expect(report).toContain("No files are deleted or merged.");
    expect(report).not.toContain("<button");
  });
  it("bounds both dimensions of a large duplicate report", () => {
    const report = html(
      Array.from({ length: 5 }, (_, group) => ({
        kind: "text",
        paths: Array.from({ length: 20 }, (_, i) => `/${group}/${i}.typ`),
      })),
    );
    expect(report).toContain("Duplicate files (5 groups)");
    expect(report.match(/<li>/g)).toHaveLength(32);
    expect(report).toContain("Page 1 of 3");
    expect(report).toContain("Page 1 of 2");
  });
});
