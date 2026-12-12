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
  if (
    text.length > MAX_SOURCE_VERSION ||
    !/^(left|center|right)$/.test(alignment)
  )
    return null;
  const matches = /^(\d+)\.(\d+):(\d+)\.(\d+)$/.exec(range.trim());
  if (!matches) return null;
  const r = Number(matches[1]),
    c = Number(matches[2]),
    last = Number(matches[3]),
    right = Number(matches[4]);
  if (!r || !c || r > last || c > right || last - r >= 100 || right - c >= 20)
    return null;
  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch {
    return null;
  }
  if (last > rows.length) return null;
  const cells = rows.slice(r - 1, last);
  if (cells.some((row) => row.length < right)) return null;
  const body = cells
    .map((row, i) => {
      const values = row
        .slice(c - 1, right)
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
    (right - c + 1) +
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
  files,
  accept,
}: {
  files: SourceFile[];
  accept: (snippet: string) => boolean;
}) {
  const options = files.filter((f) => /\.csv$/i.test(f.path));
  const [id, setId] = useState("");
  const [range, setRange] = useState("1.1:2.2");
  const [align, setAlign] = useState("left");
  const [header, setHeader] = useState(true);
  const [caption, setCaption] = useState("");
  const source = options.find((f) => f.fileId === id);
  const snippet = useMemo(
    () => source && tableSource(source.text, range, header, align, caption),
    [source, range, header, align, caption],
  );
  return (
    <details className="writing-detail">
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
          {snippet ? (
            <>
              <p>
                Static snapshot. Changes to the CSV will not update this table.
              </p>
              <pre>{snippet}</pre>
              <button type="button" onClick={() => accept(snippet)}>
                Insert reviewed table
              </button>
            </>
          ) : (
            <p>
              Use a range such as 1.1:4.3 within the CSV, up to 100 rows and 20
              columns.
            </p>
          )}
        </>
      )}
    </details>
  );
}
