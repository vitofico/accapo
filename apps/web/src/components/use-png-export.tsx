import { useEffect, useRef, useState } from "react";
import {
  browserRasterize,
  buildRasterExport,
  planRasterExport,
  splitSvgPages,
} from "../export-raster.js";
import { pageInBounds, rangeIssue } from "./proof-tools.js";
import { downloadBytes } from "../download.js";
import { useFocusTrap } from "./use-focus-trap.js";

type Writer = {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
};
type Picker = (options: {
  suggestedName: string;
}) => Promise<{ createWritable(): Promise<Writer> }>;

export function usePngExport(
  svg: string | null,
  /** Start of the exported file's name. */
  stem: string,
  fail: (message: string) => void,
) {
  const owner = useRef<AbortController | null>(null);
  const [dialog, setDialog] = useState<{ svg: string; count: number } | null>(
    null,
  );
  const [from, setFrom] = useState("1");
  const [to, setTo] = useState("1");
  const problem = dialog && rangeIssue(from, to, dialog.count);
  const total = Number(to) - Number(from) + 1;
  const [page, setPage] = useState<{ current: number; first: number; last: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useFocusTrap(root, !!dialog);
  useEffect(() => {
    root.current?.querySelector("input")?.focus();
  }, [dialog]);
  useEffect(
    () => () => {
      owner.current?.abort();
    },
    [],
  );
  const pick =
    typeof window === "undefined"
      ? undefined
      : (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker;
  async function run(first: number, last: number, disk: boolean) {
    if (!svg || owner.current) return;
    const controller = new AbortController();
    owner.current = controller;
    setPage({ current: first, first, last });
    setDialog(null);
    let stream: Writer | undefined;
    try {
      if (disk && pick) {
        const handle = await pick.call(window, {
          suggestedName: planRasterExport(last - first + 1, stem).filename,
        });
        controller.signal.throwIfAborted();
        stream = await handle.createWritable();
      }
      const result = await buildRasterExport(
        svg,
        { rasterize: browserRasterize },
        {
          base: stem,
          first,
          last,
          signal: controller.signal,
          progress: current => setPage({ current, first, last }),
          ...(stream
            ? { write: (bytes: Uint8Array) => stream!.write(bytes) }
            : {}),
        },
      );
      controller.signal.throwIfAborted();
      if (stream) await stream.close();
      else downloadBytes(result.bytes, result.filename, result.type);
    } catch (error) {
      await stream?.abort().catch(() => {});
      if (
        !controller.signal.aborted &&
        !(error instanceof Error && error.name === "AbortError")
      )
        fail(
          error instanceof Error
            ? error.message
            : "PNG export failed. Try a smaller range.",
        );
    } finally {
      owner.current = null;
      setPage(null);
    }
  }
  const start = (select = false) => {
    if (!svg || owner.current || dialog) return;
    const count = splitSvgPages(svg).length;
    if (select || count > 20) {
      setFrom("1");
      setTo(String(count));
      setDialog({ svg, count });
    }
    else void run(1, count, false);
  };
  return {
    start,
    controls: dialog ? (
      <div
        ref={root}
        className="authoring-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Export PNG pages"
        onKeyDown={(event) => {
          if (event.key === "Escape") setDialog(null);
        }}
      >
        <form
          className="authoring-panel authoring-body"
          onSubmit={(event) => {
            event.preventDefault();
            if (problem || svg !== dialog.svg) return;
            void run(Number(from), Number(to), new FormData(event.currentTarget).has("stream"));
          }}
        >
          <h2>Export PNG pages</h2>
          <p>
            Multiple pages download as a tar archive. Browser downloads are
            limited to 64 MiB.
          </p>
          <div className="proof-presets">
            <button type="button" onClick={() => { setFrom("1"); setTo(String(dialog.count)); }}>
              All {dialog.count} pages
            </button>
            <button type="button" disabled={!pageInBounds(from, dialog.count)}
              onClick={() => setTo(from)}>Only page {from}</button>
          </div>
          <label>
            First page{" "}
            <input
              type="number"
              name="first"
              min={1}
              max={dialog.count}
              value={from} onChange={event => setFrom(event.target.value)}
              aria-invalid={!pageInBounds(from, dialog.count)}
              required
            />
          </label>
          <label>
            Last page{" "}
            <input
              type="number"
              name="last"
              min={1}
              max={dialog.count}
              value={to} onChange={event => setTo(event.target.value)}
              aria-invalid={!pageInBounds(to, dialog.count) || Number(from) > Number(to)}
              required
            />
          </label>
          <p role="status">{problem ||
            `${total === 1 ? "1 page" : `${total} pages`} · ${planRasterExport(total, stem).filename}`}</p>
          {pick && (
            <label>
              <input type="checkbox" name="stream" defaultChecked /> Write
              directly to a file
            </label>
          )}
          {svg !== dialog.svg && (
            <p role="status">The proof changed. Close and reopen export.</p>
          )}
          <button type="submit" disabled={!!problem || svg !== dialog.svg}>
            Export pages
          </button>
          <button type="button" onClick={() => setDialog(null)}>
            Cancel
          </button>
        </form>
      </div>
    ) : page !== null ? (
      <div className="durability-bar">
        <span role="status">Exporting page {page.current} · {page.current - page.first + 1} of {page.last - page.first + 1}</span>
        <button type="button" onClick={() => owner.current?.abort()}>
          Cancel PNG export
        </button>
      </div>
    ) : null,
  };
}
