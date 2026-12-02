import { diffArrays } from "diff";
import type { SvgTextRun } from "@galley/compiler";
import type { ProjectInput } from "@galley/shared";

export type ReviewSide = "current" | "proposed";

export interface ChangePassage {
  /** One-based source location, including when the edit has no visual match. */
  line: number;
  lines: string[];
  context: string[];
}

/** Both passages belong to the same first contiguous edit, even after reflow. */
export function firstChangePassages(base: string, next: string) {
  const oldLines = base.split("\n");
  const newLines = next.split("\n");
  const parts = diffArrays(oldLines, newLines);
  const index = parts.findIndex((part) => part.added || part.removed);
  const line = index > 0 ? parts[0]!.value.length + 1 : 1;
  const current: string[] = [];
  const proposed: string[] = [];
  if (index >= 0) {
    for (const part of parts.slice(index, index + 2)) {
      if (part.removed) current.push(...part.value.slice(0, 6));
      else if (part.added) proposed.push(...part.value.slice(0, 6));
      else break;
    }
  }
  // For the empty side of a pure insertion/deletion, point to adjacent,
  // unchanged context only. Never substitute a distant source-map neighbour.
  const unchangedAfter =
    index < 0
      ? undefined
      : parts[index + (current.length && proposed.length ? 2 : 1)];
  const following =
    unchangedAfter && !unchangedAfter.added && !unchangedAfter.removed
      ? unchangedAfter.value.slice(0, 3)
      : [];
  const preceding =
    index > 0 ? parts[index - 1]!.value.slice(-3).reverse() : [];
  const context = [...following, ...preceding];
  return {
    current: { line: Math.min(line, oldLines.length), lines: current, context },
    proposed: {
      line: Math.min(line, newLines.length),
      lines: proposed,
      context,
    },
  };
}

const compact = (text: string) => text.replace(/\s+/gu, "");
const literalLine = (line: string) =>
  compact(line.trim().replace(/^=+\s+/, ""));

/** Typst can split a source line into several glyph runs, even across pages. */
export function indexProofText(runs: SvgTextRun[]) {
  let length = 0;
  const ends: number[] = [];
  const text = runs
    .map((run) => {
      const chunk = compact(run.text);
      length += chunk.length;
      ends.push(length);
      return chunk;
    })
    .join("");
  return { runs, text, ends };
}

type ProofText = ReturnType<typeof indexProofText>;

/**
 * Find a unique literal passage in this exact frozen proof. Repeated headings
 * (including TOC entries), programmatic layout, hyphenation and missing text
 * may have no reliable location. Leave those in the source diff. Whitespace
 * removal permits line wraps; text present on both sides is never called an edit.
 */
export function locateProofPassage(
  passage: ChangePassage,
  opposite: ChangePassage,
  proof: ProofText,
  otherProof: ProofText | undefined,
  input: ProjectInput,
) {
  const isContext = passage.lines.length === 0;
  const candidates = isContext ? passage.context : passage.lines;
  const sources = input.files.map((file) => compact(file.text));
  for (const [index, line] of candidates.entries()) {
    const text = literalLine(line);
    if (
      text.length < 4 ||
      (!isContext && (!otherProof || otherProof.text.includes(text)))
    )
      continue;
    const position = proof.text.indexOf(text);
    if (position < 0 || proof.text.indexOf(text, position + 1) >= 0) continue;
    // Avoid attributing text from another file, an unused branch or a string
    // literal to this source location when the same passage occurs twice.
    let sourcesWithMatch = 0;
    for (const source of sources) {
      const start = source.indexOf(text);
      if (start >= 0)
        sourcesWithMatch += source.indexOf(text, start + 1) < 0 ? 1 : 2;
      if (sourcesWithMatch > 1) break;
    }
    if (sourcesWithMatch !== 1) continue;

    const counterpart = literalLine(opposite.lines[index] ?? "");
    let changed = 0;
    while (changed < text.length - 1 && text[changed] === counterpart[changed])
      changed++;
    const runIndex = proof.ends.findIndex((end) => end > position + changed);
    const run = proof.runs[runIndex];
    if (run && run.rect.width > 0 && run.rect.height > 0) return run;
  }
  return undefined;
}
