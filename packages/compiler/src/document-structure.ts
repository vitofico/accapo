import type { CompiledDocumentStructure } from "@galley/shared";

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Text from evaluated Typst Content values, not from source-code stripping. */
export function contentText(value: unknown, depth = 0): string {
  if (depth > 32) return "";
  if (typeof value === "string") return value.slice(0, 100_000);
  if (Array.isArray(value))
    return value
      .slice(0, 10_000)
      .map((child) => contentText(child, depth + 1))
      .join("");
  const node = object(value);
  if (!node) return "";
  if (node.func === "space") return " ";
  if (node.func === "linebreak" || node.func === "parbreak") return "\n";
  if (typeof node.text === "string") return node.text.slice(0, 100_000);
  if (node.body !== undefined) return contentText(node.body, depth + 1);
  return contentText(node.children, depth + 1);
}

export function documentStructure(
  headings: unknown,
  tables: unknown,
): CompiledDocumentStructure {
  const rawHeadings = Array.isArray(headings) ? headings : [];
  const rawTables = Array.isArray(tables) ? tables : [];
  let truncated = rawHeadings.length > 2000 || rawTables.length > 200;
  const result: CompiledDocumentStructure = {
    headings: rawHeadings.slice(0, 2000).flatMap((value) => {
      const heading = object(value);
      const text = contentText(heading?.body).trim();
      return heading?.outlined !== false && text
        ? [
            {
              text,
              level: Math.max(1, Math.min(6, Number(heading?.level) || 1)),
            },
          ]
        : [];
    }),
    tables: rawTables.slice(0, 200).flatMap((value) => {
      const table = object(value);
      if (!table) return [];
      const columns = Array.isArray(table.columns)
        ? table.columns.length
        : typeof table.columns === "number"
          ? table.columns
          : 1;
      const cells: CompiledDocumentStructure["tables"][number]["cells"] = [];
      let supported =
        Number.isInteger(columns) && columns > 0 && columns <= 100;
      const visit = (values: unknown, header = false, depth = 0) => {
        if (!Array.isArray(values) || depth > 16) {
          supported = false;
          return;
        }
        for (const value of values) {
          if (cells.length >= 5000) {
            truncated = true;
            break;
          }
          const node = object(value);
          if (!node) {
            supported = false;
            continue;
          }
          if (node.func === "header" || node.func === "footer") {
            visit(node.children, node.func === "header", depth + 1);
            continue;
          }
          if (node.func === "hline" || node.func === "vline") continue;
          if (node.func !== "cell") {
            supported = false;
            continue;
          }
          const colspan = Number(node.colspan ?? 1),
            rowspan = Number(node.rowspan ?? 1);
          if (
            !Number.isInteger(colspan) ||
            colspan < 1 ||
            colspan > columns ||
            !Number.isInteger(rowspan) ||
            rowspan < 1 ||
            rowspan > 5000
          )
            supported = false;
          cells.push({
            text: contentText(node.body),
            header,
            colspan,
            rowspan,
            ...(typeof node.x === "number" ? { x: node.x } : {}),
            ...(typeof node.y === "number" ? { y: node.y } : {}),
          });
        }
      };
      visit(table.children);
      return [{ columns: Math.max(1, columns), cells, supported }];
    }),
    truncated: false,
  };
  result.truncated = truncated;
  return result;
}
