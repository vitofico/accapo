import { it, expect } from "vitest";
import { evaluatedTableRows } from "./evaluated-tables.js";
it("keeps evaluated headers, rows and spans while declining unsupported coordinates", () => {
  const cell = (text: string, header = false, colspan = 1) => ({
    text,
    header,
    colspan,
    rowspan: 1,
  });
  const table = {
    columns: 2,
    supported: true,
    cells: [
      cell("Name", true),
      cell("Value", true),
      cell("A"),
      cell("42"),
      cell("Combined", false, 2),
    ],
  };
  expect(
    evaluatedTableRows(table)?.map((row) => row.map((cell) => cell.text)),
  ).toEqual([["Name", "Value"], ["A", "42"], ["Combined"]]);
  expect(
    evaluatedTableRows({ ...table, cells: [{ ...cell("Positioned"), x: 1 }] }),
  ).toBeNull();
});
