import type { CollabProject } from "@galley/collab";
import { relativePosition, resolvePosition } from "./editor-session.js";
import { maskMarkup, pathCalls } from "./writing-paths.js";

export function captureInsertion(
  project: CollabProject,
  fileId: string | null,
  range?: { from: number; to: number },
) {
  if (!fileId || !range) return null;
  const text = project.fileText(fileId);
  if (!text) return null;
  const from = relativePosition(text, range.from);
  return {
    fileId,
    from,
    to: range.from === range.to ? from : relativePosition(text, range.to),
    selected: text.toString().slice(range.from, range.to),
  };
}
export type Insertion = ReturnType<typeof captureInsertion>;
export function insertionRange(
  project: CollabProject,
  fileId: string | null,
  anchor: Insertion,
) {
  if (
    !anchor ||
    !fileId ||
    anchor.fileId !== fileId ||
    project.getFile(fileId)?.deleted
  )
    return null;
  const text = project.fileText(fileId);
  if (!text) return null;
  const from = resolvePosition(text, anchor.from),
    to = resolvePosition(text, anchor.to);
  if (
    from === null ||
    to === null ||
    from > to ||
    text.toString().slice(from, to) !== anchor.selected
  )
    return null;
  return { from, to };
}
export function placeSnippet(
  text: string,
  range: { from: number; to: number } | null,
  source: string,
  inline = false,
) {
  const before = range ? text.slice(0, range.from) : text;
  const after = range ? text.slice(range.to) : "";
  if (inline) return before + source + after;
  const gap = (s: string) =>
    !s || s.endsWith("\n\n") ? "" : s.endsWith("\n") ? "\n" : "\n\n";
  return (
    before +
    gap(before) +
    source.trimEnd() +
    (after ? (/^\n[ \t]*\n/.test(after) ? "" : after.startsWith("\n") ? "\n" : "\n\n") : "\n") +
    after
  );
}
export function literalImages(text: string) {
  const masked = maskMarkup(text).text;
  const images: { name: string; offset: number }[] = [];
  for (const { kind, next: offset } of pathCalls(masked)) {
    if (kind !== "image") continue;
    const arg = /^\s*"([^"\\\n]+)"(?=\s*[,)])/.exec(text.slice(offset));
    const name = arg?.[1];
    if (!name) continue;
    let level = 1,
      i = offset;
    for (; i < masked.length && level; i++) {
      if (masked[i] === "(") level++;
      if (masked[i] === ")") level--;
    }
    if (!level && !/\balt\s*:/.test(masked.slice(offset, i)))
      images.push({ name, offset: offset + arg![0].length });
  }
  return images;
}
export function withAlt(text: string, offset: number, description: string) {
  return (
    text.slice(0, offset) +
    ", alt: " +
    JSON.stringify(description.trim()) +
    text.slice(offset)
  );
}
