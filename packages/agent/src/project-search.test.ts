import { expect, it } from "vitest";
import { searchProjectFiles } from "./project-search.js";

it("keeps UTF-16 columns after many blank lines and counts matches beyond both caps", () => {
  const prefix = "\n".repeat(10_000);
  const text = prefix + "📝İ İ\n" + "İ\n".repeat(1000);
  const result = searchProjectFiles(
    ["a", "b"].map((fileId) => ({ fileId, path: fileId, text })),
    "i\u0307",
    { maxMatchesPerFile: 2, maxFiles: 1 },
  );
  expect(result.totalMatchesAll).toBe(2004);
  expect(result.totalMatches).toBe(2);
  expect(result.files[0]?.truncated).toBe(true);
  expect(result.files[0]?.matches).toEqual([
    { line: 10001, from: 10002, snippet: "📝İ İ", columnStart: 2, columnEnd: 3 },
    { line: 10001, from: 10004, snippet: "📝İ İ", columnStart: 4, columnEnd: 5 },
  ]);
});
