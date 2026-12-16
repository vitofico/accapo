import { expect, test } from "vitest";
import { selectTableCells, tableSource } from "./DataInsert.js";

test("the CSV preview uses the same quoted, one-based range as the insert", () => {
  const csv = 'id,name,n\n1,"Lee, Sam",2\n2,Jones,4';
  expect(selectTableCells(csv, "2.2:3.3")).toEqual([["Lee, Sam", "2"], ["Jones", "4"]]);
  const source = tableSource(csv, "2.2:3.3", false, "right", "");
  expect(source).toContain('columns: 2');
  expect(source).toContain('"Lee, Sam"');
  expect(source).not.toContain("name");
});

test.each([
  ["0.1:2.1", "start at 1"],
  ["2.1:1.2", "top-left"],
  ["1.1:2.2", "Row 2"],
  ["1.1:3.1", "2 rows"],
  ["1.1:1.21", "20 columns"],
  ["1.1:101.1", "100 rows"],
])("explains invalid CSV range %s and prevents insertion", (range, reason) => {
  const csv = "a,b\n1";
  expect(selectTableCells(csv, range)).toContain(reason);
  expect(tableSource(csv, range, true, "left", "")).toBeNull();
});
