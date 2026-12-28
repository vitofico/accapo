/**
 * Source position mapping: Typst's 0-based `line:column` ranges to the editor's
 * UTF-16 offsets, and back to 1-based line/column.
 *
 * The `Diagnostic` contract (`@galley/shared`) canonicalizes on UTF-16 offsets
 * with **1-based** line/column derived from them (see docs/compiler.md,
 * "Diagnostics normalization").
 */

import type { SourcePosition } from "@galley/shared";

/**
 * Precomputed view over a source string for converting between UTF-16 offsets
 * and line/column positions. Build once per source
 * (per compile); reuse for every diagnostic.
 */
export class SourceMapper {
  private readonly source: string;
  /** UTF-16 index at which each line begins; `lineStarts[0] === 0`. */
  private readonly lineStarts: number[];

  constructor(source: string) {
    this.source = source;
    const starts = [0];
    for (let i = 0; i < source.length; i++) {
      // 0x0a === '\n'. CR is treated as ordinary text; the app normalizes line
      // endings to '\n' before compiling (see docs/editing-and-diff.md).
      if (source.charCodeAt(i) === 0x0a) starts.push(i + 1);
    }
    this.lineStarts = starts;
  }

  /** Length of the source in UTF-16 code units. */
  get length(): number {
    return this.source.length;
  }

  /**
   * 1-based line/column for a UTF-16 offset. Column is in UTF-16 code units to
   * match CodeMirror. Clamps the offset to `[0, length]`.
   */
  positionAt(utf16Offset: number): SourcePosition {
    const offset = Math.max(0, Math.min(utf16Offset, this.length));
    // Greatest line start <= offset (binary search).
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((this.lineStarts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    const lineStart = this.lineStarts[lo] ?? 0;
    return { line: lo + 1, column: offset - lineStart + 1 };
  }

  /**
   * UTF-16 offset for a 0-based (line, column). The inverse of `positionAt`,
   * used to canonicalize Typst's `line:column` diagnostic ranges into offsets.
   * Column is in UTF-16 code units; both are clamped into range, and the column
   * is clamped to the end of its line (never spilling past the newline).
   */
  offsetAt(line0: number, column0: number): number {
    const li = Math.max(0, Math.min(line0, this.lineStarts.length - 1));
    const base = this.lineStarts[li] ?? 0;
    const next = this.lineStarts[li + 1];
    const lineEnd = next !== undefined ? next - 1 : this.length; // exclude the '\n'
    return Math.min(base + Math.max(0, column0), lineEnd);
  }
}
