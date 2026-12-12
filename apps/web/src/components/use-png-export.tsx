import { useEffect, useRef, useState } from "react";
import {
  browserRasterize,
  buildRasterExport,
  planRasterExport,
  splitSvgPages,
} from "../export-raster.js";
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
  fail: (message: string) => void,
) {
  const owner = useRef<AbortController | null>(null);
  const [dialog, setDialog] = useState<{ svg: string; count: number } | null>(
    null,
  );
  const [page, setPage] = useState<number | null>(null);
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
    setPage(first);
    setDialog(null);
    let stream: Writer | undefined;
    try {
      if (disk && pick) {
        const handle = await pick.call(window, {
          suggestedName: planRasterExport(last - first + 1, "document")
            .filename,
        });
        controller.signal.throwIfAborted();
        stream = await handle.createWritable();
      }
      const result = await buildRasterExport(
        svg,
        { rasterize: browserRasterize },
        {
          first,
          last,
          signal: controller.signal,
          progress: setPage,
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
    if (select || count > 20) setDialog({ svg, count });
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
            const form = new FormData(event.currentTarget);
            const first = Number(form.get("first")),
              last = Number(form.get("last"));
            if (first > last) {
              fail("The first page must precede the last.");
              return;
            }
            void run(first, last, form.has("stream"));
          }}
        >
          <h2>Export PNG pages</h2>
          <p>
            Multiple pages download as a tar archive. Browser downloads are
            limited to 64 MiB.
          </p>
          <label>
            First page{" "}
            <input
              type="number"
              name="first"
              min={1}
              max={dialog.count}
              defaultValue={1}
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
              defaultValue={dialog.count}
              required
            />
          </label>
          {pick && (
            <label>
              <input type="checkbox" name="stream" defaultChecked /> Write
              directly to a file
            </label>
          )}
          {svg !== dialog.svg && (
            <p role="status">The proof changed. Close and reopen export.</p>
          )}
          <button type="submit" disabled={svg !== dialog.svg}>
            Export pages
          </button>
          <button type="button" onClick={() => setDialog(null)}>
            Cancel
          </button>
        </form>
      </div>
    ) : page !== null ? (
      <div className="durability-bar">
        <span role="status">Exporting page {page}</span>
        <button type="button" onClick={() => owner.current?.abort()}>
          Cancel PNG export
        </button>
      </div>
    ) : null,
  };
}
