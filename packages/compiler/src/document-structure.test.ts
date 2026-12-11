import { it, expect } from "vitest";
import { contentText, documentStructure } from "./document-structure.js";
it("extracts evaluated styled content without treating source syntax as prose", () => {
  expect(
    contentText({
      func: "sequence",
      children: [
        { func: "text", text: "A" },
        { func: "space" },
        { func: "strong", body: { func: "text", text: "heading" } },
      ],
    }),
  ).toBe("A heading");
  expect(documentStructure(null, {}).headings).toEqual([]);
});
it("does not claim semantic table support for unknown cells or invalid spans", () => {
  const parsed = documentStructure(
    [],
    [
      {
        columns: ["auto", "auto"],
        children: [
          {
            func: "header",
            children: [{ func: "cell", body: { func: "text", text: "Label" } }],
          },
          {
            func: "cell",
            colspan: 4,
            body: { func: "text", text: "Too wide" },
          },
        ],
      },
    ],
  );
  expect(parsed.tables[0]!.supported).toBe(false);
  expect(parsed.tables[0]!.cells[0]).toMatchObject({
    text: "Label",
    header: true,
  });
});
it("bounds generated heading and table metadata", () => {
  const parsed = documentStructure(
    Array.from({ length: 2500 }, () => ({
      level: 2,
      body: { func: "text", text: "Generated" },
    })),
    [],
  );
  expect(parsed.headings).toHaveLength(2000);
  expect(parsed.truncated).toBe(true);
});
