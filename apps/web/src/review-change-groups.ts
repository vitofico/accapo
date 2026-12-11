import { diffArrays } from "diff";
import type { ChangePassage } from "./proposal-change-location.js";

export interface ReviewChangeGroup {
  id: number;
  current: ChangePassage;
  proposed: ChangePassage;
  before: string[];
  after: string[];
}
export function reviewChangeGroups(
  base: string,
  next: string,
): ReviewChangeGroup[] {
  const parts = diffArrays(base.split("\n"), next.split("\n"));
  const groups: ReviewChangeGroup[] = [];
  let oldLine = 1,
    newLine = 1;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (!part.added && !part.removed) {
      oldLine += part.value.length;
      newLine += part.value.length;
      continue;
    }
    const oldStart = oldLine,
      newStart = newLine;
    const preceding = i > 0 ? parts[i - 1]!.value.slice(-3).reverse() : [];
    const before: string[] = [],
      after: string[] = [];
    while (i < parts.length && (parts[i]!.added || parts[i]!.removed)) {
      const current = parts[i]!;
      if (current.removed) {
        before.push(...current.value);
        oldLine += current.value.length;
      }
      if (current.added) {
        after.push(...current.value);
        newLine += current.value.length;
      }
      i++;
    }
    const context = [...(parts[i]?.value.slice(0, 3) ?? []), ...preceding];
    groups.push({
      id: groups.length,
      before,
      after,
      current: {
        line: Math.min(oldStart, base.split("\n").length),
        lines: before.slice(0, 6),
        context,
      },
      proposed: {
        line: Math.min(newStart, next.split("\n").length),
        lines: after.slice(0, 6),
        context,
      },
    });
    i--;
  }
  return groups;
}

/** Rebuild a new scratch candidate from complete independent diff groups. */
export function stageReviewChanges(
  base: string,
  next: string,
  selected: ReadonlySet<number>,
): string {
  const parts = diffArrays(base.split("\n"), next.split("\n"));
  const output: string[] = [];
  let group = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (!part.added && !part.removed) {
      output.push(...part.value);
      continue;
    }
    while (i < parts.length && (parts[i]!.added || parts[i]!.removed)) {
      const changed = parts[i]!;
      if (selected.has(group) ? changed.added : changed.removed)
        output.push(...changed.value);
      i++;
    }
    group++;
    i--;
  }
  return output.join("\n");
}
