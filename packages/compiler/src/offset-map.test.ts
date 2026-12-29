import { describe, it, expect } from "vitest";
import { SourceMapper } from "./offset-map.js";

describe("SourceMapper.positionAt", () => {
  it("gives 1-based line/column for ASCII across newlines", () => {
    const m = new SourceMapper("hello\nworld");
    expect(m.positionAt(0)).toEqual({ line: 1, column: 1 });
    expect(m.positionAt(5)).toEqual({ line: 1, column: 6 }); // the '\n' itself
    expect(m.positionAt(6)).toEqual({ line: 2, column: 1 }); // 'w'
    expect(m.positionAt(11)).toEqual({ line: 2, column: 6 }); // end
  });

  it("counts columns in UTF-16 units, unaffected by prior byte width", () => {
    // "é\nx": é = 1 UTF-16 unit on line 1; 'x' is line 2 col 1.
    const m = new SourceMapper("é\nx");
    expect(m.positionAt(0)).toEqual({ line: 1, column: 1 }); // é
    expect(m.positionAt(2)).toEqual({ line: 2, column: 1 }); // x
  });

  it("handles the empty string", () => {
    const m = new SourceMapper("");
    expect(m.length).toBe(0);
    expect(m.positionAt(0)).toEqual({ line: 1, column: 1 });
  });

  it("clamps out-of-range offsets to the end", () => {
    const m = new SourceMapper("ab\ncd");
    expect(m.positionAt(999)).toEqual({ line: 2, column: 3 });
  });
});
