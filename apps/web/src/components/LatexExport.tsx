import { useEffect, useRef, useState } from "react";
import type { ProjectSnapshot } from "@galley/collab";
import { downloadBytes } from "../download.js";
import type { LoadAsset } from "../latex/archive.js";
import type { ExportRequest, Prepared } from "../latex/export.js";
import { journals, type Journal } from "../latex/template.js";
import { useFocusTrap } from "./use-focus-trap.js";

type Props = {
  snapshot: ProjectSnapshot;
  load: LoadAsset;
  close: () => void;
};

export function LatexExport({ snapshot, load, close }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [journal, setJournal] = useState<Journal | "custom">("IEEEtran");
  const [file, setFile] = useState<File>();
  const [review, setReview] = useState<{
    result: Prepared;
    bytes: Uint8Array;
    source: ProjectSnapshot;
  }>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const worker = useRef<Worker | null>(null);
  useFocusTrap(root, true);
  useEffect(() => {
    root.current?.querySelector("select")?.focus();
    return () => {
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);
  const stale = review && review.source !== snapshot;
  function reset() {
    setProblem("");
    setReview(undefined);
  }
  async function prepare() {
    reset();
    setBusy(true);
    try {
      let template: ExportRequest["template"];
      if (journal === "custom") {
        if (!file || file.size > 1024 * 1024)
          throw new Error("Choose a .tex file up to 1 MiB.");
        template = { tex: await file.text() };
      } else template = { journal };
      if (!root.current) return;
      const task = new Worker(
        new URL("../latex/export.worker.ts", import.meta.url),
        { type: "module" },
      );
      worker.current = task;
      const result = await new Promise<Prepared>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("Conversion timed out.")),
          30000,
        );
        task.onerror = () => {
          clearTimeout(timeout);
          reject(new Error("The LaTeX converter failed to start."));
        };
        task.onmessage = ({ data }) => {
          clearTimeout(timeout);
          if (data.error) reject(new Error(data.error));
          else resolve(data.result);
        };
        task.postMessage({ snapshot, template });
      });
      const { archiveLatex } = await import("../latex/archive.js");
      const bytes = await archiveLatex(result, load);
      setReview({ result, bytes, source: snapshot });
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : "Could not prepare the LaTeX archive.",
      );
    } finally {
      worker.current?.terminate();
      worker.current = null;
      setBusy(false);
    }
  }
  return (
    <div
      ref={root}
      className="authoring-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="latex-title"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="authoring-panel">
        <header className="authoring-header">
          <h2 className="authoring-title" id="latex-title">
            Export LaTeX
          </h2>
          <button
            type="button"
            className="authoring-close"
            aria-label="Close"
            onClick={close}
          >
            ×
          </button>
        </header>
        <div className="authoring-body">
          <label>
            Journal template
            <select
              className="authoring-input"
              value={journal}
              disabled={busy}
              onChange={(event) => {
                reset();
                setJournal(event.target.value as Journal | "custom");
              }}
            >
              {Object.entries(journals).map(([id, item]) => (
                <option key={id} value={id}>
                  {item.name} ({id})
                </option>
              ))}
              <option value="custom">Use a .tex file…</option>
            </select>
          </label>
          {journal === "custom" && (
            <>
              <label>
                Template file
                <input
                  className="authoring-input"
                  type="file"
                  accept=".tex"
                  disabled={busy}
                  onChange={(event) => {
                    reset();
                    setFile(event.target.files?.[0]);
                  }}
                />
              </label>
              <div className="authoring-report">
                Put <code>{"{{body}}"}</code> inside the document. Optional
                markers include{" "}
                <code>
                  {
                    "{{title}}, {{author}}, {{affiliation}}, {{abstract}}, {{bibliography}}"
                  }
                </code>
                . Without a body marker, IEEEtran, elsarticle and revtex4-2
                templates keep the preamble and replace the entire sample
                document.
              </div>
            </>
          )}
          <div className="authoring-status">
            Conversion runs locally. Review equations, references and formatting
            before submission. Only compile trusted templates and
            bibliographies. Supply any custom class or style files separately.
          </div>
          {problem && (
            <div role="alert" className="authoring-status" data-ok="false">
              {problem}
            </div>
          )}
          {stale ? (
            <div role="status">The project changed. Prepare a fresh copy.</div>
          ) : (
            review && (
              <>
                <div role="status">
                  main.tex · {review.result.assets.length} images ·{" "}
                  {review.result.bibs.length} bibliographies
                </div>
                {review.result.warnings.length > 0 && (
                  <details open className="authoring-report">
                    <summary>
                      Review notes ({review.result.warnings.length})
                    </summary>
                    <ul>
                      {review.result.warnings.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <details className="authoring-report">
                  <summary>Preview main.tex</summary>
                  <textarea
                    className="authoring-input"
                    aria-label="LaTeX source"
                    rows={10}
                    value={review.result.tex}
                    readOnly
                  />
                </details>
              </>
            )
          )}
          <div className="authoring-actions">
            {review && !stale ? (
              <button
                className="authoring-primary"
                type="button"
                onClick={() => {
                  downloadBytes(
                    review.bytes,
                    "manuscript.zip",
                    "application/zip",
                  );
                  close();
                }}
              >
                Download ZIP
              </button>
            ) : (
              <button
                type="button"
                className="authoring-primary"
                disabled={busy || (journal === "custom" && !file)}
                onClick={() => void prepare()}
              >
                {busy ? "Preparing…" : "Prepare LaTeX"}
              </button>
            )}
            <button
              type="button"
              className="authoring-secondary"
              onClick={close}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
