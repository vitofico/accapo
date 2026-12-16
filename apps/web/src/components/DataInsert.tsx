import { useState, useMemo } from "react";
import { MAX_SOURCE_VERSION, parseCsv } from "../document-workbench.js";
import type { SourceFile } from "../writing-paths.js";

export function decodeData(path: string, bytes: Uint8Array) {
  if (bytes.length > MAX_SOURCE_VERSION)
    throw Error("Choose a data file under 500 KB.");
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  if (!text || text.includes("\0")) throw Error("Choose UTF-8 data.");
  if (/\.json$/i.test(path)) JSON.parse(text);
  else if (/\.csv$/i.test(path)) parseCsv(text);
  else throw Error("Choose JSON or CSV.");
  return text;
}
type Asset = { fileId: string; hash: string; size: number; path: string };
export function DataAssets({
  assets,
  load,
  convert,
}: {
  assets: Asset[];
  load: (hash: string) => Promise<Uint8Array | undefined>;
  convert: (f: Asset, text: string) => boolean;
}) {
  const [pending, setPending] = useState<{ f: Asset; text: string } | null>(
    null,
  );
  const [message, setMessage] = useState("");
  const choices = assets.filter((f) => /\.(csv|json)$/i.test(f.path));
  if (!choices.length && !message) return null;
  return (
    <details className="writing-detail">
      <summary>Convert uploaded data to text</summary>
      {choices.map((f) => (
        <button
          type="button"
          key={f.fileId}
          onClick={async () => {
            setPending(null);
            setMessage("");
            try {
              if (f.size > MAX_SOURCE_VERSION)
                throw Error("File exceeds the 500 KB limit.");
              const bytes = await load(f.hash);
              if (!bytes) throw Error("Wait for the data to finish syncing.");
              setPending({ f, text: decodeData(f.path, bytes) });
            } catch (error) {
              setMessage(
                error instanceof Error ? error.message : "Cannot read data.",
              );
            }
          }}
        >
          {f.path}
        </button>
      ))}
      {pending && (
        <>
          <p>
            Replace {pending.f.path} with editable UTF-8 text at the same path.
            This preserves project links.
          </p>
          <pre>{pending.text.slice(0, 2000)}</pre>
          <button
            type="button"
            onClick={() => {
              const ok = convert(pending.f, pending.text);
              setMessage(
                ok
                  ? "Converted. Select this file in Living numbers."
                  : "File changed or path is in use. Review it again.",
              );
              setPending(null);
            }}
          >
            Convert to text
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </details>
  );
}

export function tableSource(
  text: string,
  range: string,
  header: boolean,
  alignment: string,
  caption: string,
) {
  const selection = selectTableCells(text, range);
  return typeof selection === "string"
    ? null
    : renderTable(selection, header, alignment, caption);
}

export function selectTableCells(
  text: string,
  range: string,
): string[][] | string {
  if (text.length > MAX_SOURCE_VERSION)
    return "Choose a smaller CSV (up to 500 KB).";
  const matches = /^(\d+)\.(\d+):(\d+)\.(\d+)$/.exec(range.trim());
  if (!matches) return "Enter row.column:row.column, for example 1.1:4.3.";
  const r = Number(matches[1]),
    c = Number(matches[2]),
    last = Number(matches[3]),
    right = Number(matches[4]);
  if (!r || !c) return "Rows and columns start at 1.";
  if (r > last || c > right)
    return "Start with the top-left cell and end at the bottom-right.";
  if (last - r >= 100 || right - c >= 20)
    return "Select up to 100 rows and 20 columns.";
  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch {
    return "Check the CSV for an unclosed quoted field.";
  }
  if (last > rows.length)
    return `The CSV contains ${rows.length} rows. Reduce the last row.`;
  const cells = rows.slice(r - 1, last);
  const short = cells.findIndex((row) => row.length < right);
  if (short >= 0)
    return `Row ${r + short} only has ${cells[short]!.length} columns.`;
  return cells.map((row) => row.slice(c - 1, right));
}

function renderTable(
  cells: string[][],
  header: boolean,
  alignment: string,
  caption: string,
) {
  if (!/^(left|center|right)$/.test(alignment)) return null;
  const body = cells
    .map((row, i) => {
      const values = row
        .map((value) => "[" + "#text(" + JSON.stringify(value) + ")]")
        .join(", ");
      return (
        "  " +
        (header && i === 0 ? "table.header(" + values + ")" : values) +
        ","
      );
    })
    .join("\n");
  const table =
    "table(columns: " +
    cells[0]!.length +
    ", align: " +
    alignment +
    ",\n" +
    body +
    "\n)";
  return caption.trim()
    ? "#figure(" +
        table +
        ", caption: [#text(" +
        JSON.stringify(caption) +
        ")])"
    : "#" + table;
}
export function TableInsert({
  close,
  files,
  accept,
}: {
  files: SourceFile[];
  close: () => void;
  accept: (snippet: string) => boolean;
}) {
  const options = files.filter((f) => /\.csv$/i.test(f.path));
  const [id, setId] = useState("");
  const [columns, setColumns] = useState(2);
  const [rows, setRows] = useState(2);
  const [range, setRange] = useState("1.1:2.2");
  const [align, setAlign] = useState("left");
  const [header, setHeader] = useState(true);
  const [caption, setCaption] = useState("");
  const source = options.find((f) => f.fileId === id);
  const selection = useMemo(
    () => source && selectTableCells(source.text, range),
    [source, range],
  );
  const snippet = useMemo(
    () =>
      Array.isArray(selection) &&
      renderTable(selection, header, align, caption),
    [selection, header, align, caption],
  );
  return (
    <div className="authoring-panel authoring-panel--docked">
      <header className="authoring-header">
        <h2 className="authoring-title">Insert table</h2>
        <button type="button" className="authoring-close" aria-label="Close" onClick={close}>×</button>
      </header>
      <div className="authoring-body">
        <div className="authoring-actions">
          <label>Columns <select value={columns} onChange={event => setColumns(Number(event.target.value))}>
            {Array.from({length:10}, (_,i) => <option key={i}>{i+1}</option>)}
          </select></label>
          <label>Rows <select value={rows} onChange={event => setRows(Number(event.target.value))}>
            {Array.from({length:20}, (_,i) => <option key={i}>{i+1}</option>)}
          </select></label>
        </div>
        <button className="authoring-primary table-start" type="button" onClick={() => {
          const header = Array.from({length:columns}, (_,i) => "[Column " + (i+1) + "]").join(", ");
          const body = Array.from({length:rows}, (_,r) => "  " + Array.from({length:columns},
            (_,c) => "[" + (r*columns+c < 26 ? String.fromCharCode(65+r*columns+c) : "") + "]").join(", ") + ",");
          accept(["#table(", "  columns: " + columns + ",", "  table.header(" + header + "),", ...body, ")"].join("\n"));
        }}>Insert editable {columns} × {rows} table</button>
      <details className="writing-detail" open={options.length > 0}>
      <summary>Insert a table from CSV</summary>
      {!options.length ? (
        <p>Import a CSV in Living numbers first.</p>
      ) : (
        <>
          <label>
            CSV{" "}
            <select value={id} onChange={(e) => setId(e.target.value)}>
              <option value="">Choose data</option>
              {options.map((f) => (
                <option key={f.fileId} value={f.fileId}>
                  {f.path}
                </option>
              ))}
            </select>
          </label>
          <label>
            Range (row.column to row.column){" "}
            <input value={range} onChange={(e) => setRange(e.target.value)} />
          </label>
          {range !== "1.1:2.2" && (
            <button type="button" onClick={() => setRange("1.1:2.2")}>
              Reset range
            </button>
          )}
          <label>
            <input
              type="checkbox"
              checked={header}
              onChange={(e) => setHeader(e.target.checked)}
            />{" "}
            First selected row is a header
          </label>
          <label>
            Alignment{" "}
            <select value={align} onChange={(e) => setAlign(e.target.value)}>
              {["left", "center", "right"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Caption{" "}
            <input
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
            />
          </label>
          {caption && (
            <button type="button" onClick={() => setCaption("")}>
              Clear caption
            </button>
          )}
          {snippet && Array.isArray(selection) ? (
            <>
              <p>
                Static snapshot. Changes to the CSV will not update this table.
              </p>
              <p role="status">
                {selection.length} rows × {selection[0]!.length} columns
              </p>
              <div className="csv-preview">
                <table aria-label="Selected CSV cells">
                  <tbody>
                    {selection.slice(0, 5).map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) =>
                          header && i === 0 ? (
                            <th scope="col" key={j}>
                              {cell}
                            </th>
                          ) : (
                            <td key={j}>{cell}</td>
                          ),
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {selection.length > 5 && (
                <small>
                  First five rows shown. All selected rows will be inserted.
                </small>
              )}
              <details>
                <summary>Review Typst source</summary>
                <pre>{snippet}</pre>
              </details>
              <button type="button" onClick={() => accept(snippet)}>
                Insert reviewed table
              </button>
            </>
          ) : (
            <p role="status">
              {selection ??
                "Choose a CSV to preview up to 100 rows and 20 columns."}
            </p>
          )}
        </>
      )}
      </details>
      </div>
    </div>
  );
}
