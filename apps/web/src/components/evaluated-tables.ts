import type { CompiledDocumentStructure } from "@galley/shared";
type Table = CompiledDocumentStructure["tables"][number];
type Cell = Table["cells"][number];

/** Positions implicit cells with spans; unsupported explicit coordinates keep a
 * readable flat fallback rather than inventing a misleading HTML table. */
export function evaluatedTableRows(table: Table): Cell[][] | null {
  if (
    !table.supported ||
    table.cells.some((cell) => cell.x !== undefined || cell.y !== undefined)
  )
    return null;
  const rows: Cell[][] = [];
  const occupied: boolean[][] = [];
  let x = 0,
    y = 0;
  for (const cell of table.cells) {
    while (occupied[y]?.[x] || x >= table.columns) {
      x++;
      if (x >= table.columns) {
        x = 0;
        y++;
      }
      if (y > 5000) return null;
    }
    if (x + cell.colspan > table.columns) return null;
    for (let row = y; row < y + cell.rowspan; row++) {
      occupied[row] ??= [];
      for (let col = x; col < x + cell.colspan; col++) {
        if (occupied[row]![col]) return null;
        occupied[row]![col] = true;
      }
    }
    (rows[y] ??= []).push(cell);
    x += cell.colspan;
    if (x >= table.columns) {
      x = 0;
      y++;
    }
  }
  return rows;
}
