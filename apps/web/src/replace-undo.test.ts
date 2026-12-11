import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { captureReplaceUndo } from "./replace-undo.js";
import { searchProjectFiles } from "./project-search.js";
import { matchKey, planSearchResults } from "./project-replace.js";
const files = [
  { fileId: "a", path: "/chapters/a.typ", text: "Cat cat cats cat猫 cat." },
  { fileId: "b", path: "/chapters/b.bib", text: "cat" },
  { fileId: "c", path: "/other.typ", text: "cat" },
];
describe("scoped replacements", () => {
  it("uses the displayed Unicode word matches, scope and exclusions", () => {
    const result = searchProjectFiles(files, "cat", {
      caseSensitive: true,
      wholeWord: true,
      pathContains: "chapters/",
      extension: ".typ",
    });
    expect(result.totalMatches).toBe(2);
    const plan = planSearchResults(
      files,
      result,
      "dog",
      new Set([matchKey("a", 4)]),
    );
    expect(plan.totalReplacements).toBe(1);
    expect(plan.files[0]?.nextText).toBe("Cat cat cats cat猫 dog.");
  });
  for (const replacement of ["hound", ""])
    it(
      "anchors unrelated edits and refuses overlaps for " +
        JSON.stringify(replacement),
      () => {
        const result = searchProjectFiles(files, "cat", { wholeWord: true });
        const plan = planSearchResults(files, result, replacement);
        const doc = new Y.Doc();
        for (const f of plan.files) doc.getText(f.fileId).insert(0, f.nextText);
        const text = doc.getText("a");
        const undo = captureReplaceUndo(plan.files, replacement, (id) =>
          doc.getText(id),
        );
        text.insert(text.toString().indexOf("cats"), "outside ");
        expect(undo.resolve()?.[0]?.nextText).toBe(
          "Cat cat outside cats cat猫 cat.",
        );
        text.insert(replacement ? 1 : 0, "conflict");
        expect(undo.resolve()).toBeNull();
        doc.destroy();
      },
    );
});
