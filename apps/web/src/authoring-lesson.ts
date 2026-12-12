import type { PreviewSourceMap } from "@galley/shared";

export const lessonTypes = [
  "Heading",
  "Reference",
  "Table",
  "Equation",
] as const;
export type LessonType = (typeof lessonTypes)[number];
export type Lesson = {
  kind: LessonType;
  page?: number;
  first: string;
  second: string;
};
export const examples: Record<LessonType, Lesson> = {
  Heading: { kind: "Heading", first: "Next steps", second: "" },
  Reference: { kind: "Reference", first: "Results", second: "lesson-results" },
  Table: { kind: "Table", first: "Apples", second: "12" },
  Equation: { kind: "Equation", first: "2", second: "3" },
};

/** Match only a mapped, active-file line. Never run or import the document in the lesson. */
export function mappedLesson(
  map: PreviewSourceMap | null | undefined,
  path: string,
  line: number,
  text: string,
): Lesson {
  const match = map?.entries.find(
    (entry) =>
      (!entry.filePath || entry.filePath === path) &&
      entry.start.line <= line &&
      (entry.end.line > line ||
        (entry.end.line === line && entry.end.column > 0)),
  );
  if (!match) return examples.Heading;
  const page = match.page + 1;
  const heading = /^\s*=+\s+([^<\n]{1,80})/.exec(text);
  if (heading) return { ...examples.Heading, first: heading[1]!.trim(), page };
  if (/#table\s*\(/.test(text)) return { ...examples.Table, page };
  if (/\$[^$]+\$/.test(text)) return { ...examples.Equation, page };
  if (/@[\w-]+/.test(text)) return { ...examples.Reference, page };
  return examples.Heading;
}

export const instructions: Record<LessonType, [string, string, string?]> = {
  Heading: [
    "Start a line with = and a space. Add another = for a subsection.",
    "Heading text",
  ],
  Reference: [
    "Attach a unique label in angle brackets. Type @ and the label later to link back.",
    "Section title",
    "Unique label",
  ],
  Table: [
    "Set the number of columns. Each bracketed cell fills the next space in the row.",
    "Item",
    "Quantity",
  ],
  Equation: [
    "Use dollar signs around math. The caret raises a number to a power.",
    "Base",
    "Exponent",
  ],
};

/** Values are literals in the example. Labels and numbers use restricted grammars. */
export function lessonSource({ kind, first, second }: Lesson): string | null {
  const text = (value: string) =>
    /^[\p{L}\p{M}\p{N} ,.!?]+$/u.test(value)
      ? value
      : "#text(" + JSON.stringify(value) + ")";
  if (!first.trim() || (kind !== "Heading" && !second.trim())) return null;
  switch (kind) {
    case "Heading":
      return "= " + text(first);
    case "Reference":
      return /^[A-Za-z][A-Za-z0-9-]*$/.test(second)
        ? '#[\n#set heading(numbering: "1.")\n= ' +
            text(first) +
            " <" +
            second +
            ">\n\nSee @" +
            second +
            ".\n]"
        : null;
    case "Table":
      return (
        "#table(\n  columns: 2,\n  [Item], [Quantity],\n  [" +
        text(first) +
        "], [" +
        text(second) +
        "],\n)"
      );
    case "Equation":
      return [first, second].every((n) => /^\d{1,4}$/.test(n))
        ? "$ " + first + "^(" + second + ") $"
        : null;
  }
}
