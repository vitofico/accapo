import { it, expect } from "vitest";
import { documentHeadings, evaluatedHeadings } from "./document-navigation.js";
it("lists included headings once in rendered order and omits unrendered files", () => {
  const files = [
    { fileId: "main", path: "/main.typ", text: "= Title" },
    { fileId: "chapter", path: "/chapter.typ", text: "= Chapter\nHello" },
    { fileId: "unused", path: "/unused.typ", text: "= Unused" },
  ];
  const map = {
    pages: [
      { widthPt: 600, heightPt: 800 },
      { widthPt: 600, heightPt: 800 },
    ],
    entries: [
      {
        filePath: "/chapter.typ",
        start: { line: 1, column: 2 },
        end: { line: 1, column: 9 },
        page: 1,
        rect: { x: 20, y: 820, width: 60, height: 12 },
      },
      {
        filePath: "/main.typ",
        start: { line: 1, column: 2 },
        end: { line: 1, column: 7 },
        page: 0,
        rect: { x: 20, y: 20, width: 60, height: 12 },
      },
    ],
  };
  expect(documentHeadings(files, map).map((heading) => heading.fileId)).toEqual(
    ["main", "chapter"],
  );
  expect(documentHeadings(files).map((heading) => heading.fileId)).toEqual([
    "main",
    "chapter",
    "unused",
  ]);
});
it("keeps evaluated generated headings and joins styled text runs without guessing ambiguous locations", () => {
  const map = {
    pages: [{ widthPt: 600, heightPt: 800 }],
    entries: [
      {
        filePath: "/chapter.typ",
        start: { line: 1, column: 0 },
        end: { line: 1, column: 20 },
        page: 0,
        rect: { x: 10, y: 20, width: 30, height: 12 },
      },
    ],
    document: {
      headings: [
        { text: "Generated title", level: 2 },
        { text: "Repeated", level: 1 },
      ],
      tables: [],
      truncated: false,
    },
  };
  const runs = [
    {
      text: "Generated",
      page: 0,
      rect: { x: 10, y: 20, width: 30, height: 12 },
    },
    { text: "title", page: 0, rect: { x: 43, y: 20, width: 20, height: 12 } },
    {
      text: "Repeated",
      page: 0,
      rect: { x: 10, y: 50, width: 30, height: 12 },
    },
    {
      text: "Repeated",
      page: 0,
      rect: { x: 10, y: 100, width: 30, height: 12 },
    },
  ];
  const headings = evaluatedHeadings(map, runs, [
    {
      fileId: "chapter",
      path: "/chapter.typ",
      text: "#heading(level: 2)[Generated title]",
    },
  ]);
  expect(headings[0]).toMatchObject({
    title: "Generated title",
    level: 2,
    page: 0,
    source: { fileId: "chapter", offset: 0 },
  });
  expect(headings[1]!.rect).toBeUndefined();
  expect(headings[1]!.source).toBeUndefined();
});
