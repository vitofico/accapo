import { useEffect, useRef, useState } from "react";
import type { CollabProject, ProjectSnapshot } from "@galley/collab";
import type { Rehearsal } from "../recovery-rehearsal.js";
import { compilerAssetUrls } from "../compiler-assets.js";
import { deployBase } from "../base.js";
import { MAX_ZIP_BYTES } from "./import-project.js";
import { useFocusTrap } from "./use-focus-trap.js";

export function RecoveryRehearsal({
  project,
  live,
  close,
  onVerified,
}: {
  project: CollabProject;
  live: string | null;
  close: () => void;
  onVerified: (view: ProjectSnapshot, revision: string) => void | Promise<void>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const worker = useRef<Worker | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<
    (Rehearsal & { revision: string }) | null
  >(null);
  useFocusTrap(root, true);
  useEffect(() => {
    root.current?.querySelector("input")?.focus();
    return () => {
      clearTimeout(timeout.current);
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);
  function verify(tar: File) {
    if (worker.current) return;
    setError("");
    setReport(null);
    if (tar.size > MAX_ZIP_BYTES) {
      setError("Archive exceeds 128 MiB.");
      return;
    }
    const revision = project.revision(),
      view = project.snapshot();
    let task: Worker;
    try {
      task = new Worker(new URL("../rehearsal.worker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      setError("The isolated local compiler could not start.");
      return;
    }
    worker.current = task;
    setBusy(true);
    function finish(message?: string) {
      clearTimeout(timeout.current);
      task.terminate();
      if (worker.current !== task) return;
      worker.current = null;
      setBusy(false);
      if (message) setError(message);
    }
    timeout.current = setTimeout(
      () =>
        finish("The local rehearsal timed out. Check the source and retry."),
      60000,
    );
    task.onerror = () =>
      finish(
        "The isolated local compiler failed. Retry with the bundled compiler available.",
      );
    task.onmessage = ({
      data,
    }: MessageEvent<{ report?: Rehearsal; error?: string }>) => {
      if (worker.current !== task) return;
      finish(data.error);
      if (!data.report) return;
      setReport({ ...data.report, revision });
      if (!data.report.issues.length && project.revision() === revision)
        void Promise.resolve(onVerified(view, revision)).catch(() =>
          setError("The verification record could not be saved."),
        );
    };
    try {
      task.postMessage({
        tar,
        view,
        live,
        assets: compilerAssetUrls(deployBase()),
      });
    } catch {
      finish("Unable to read this file. Select the archive again.");
    }
  }
  return (
    <div
      ref={root}
      className="authoring-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Verify a saved archive"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <section className="authoring-panel authoring-body">
        <h2>Verify a saved archive</h2>
        <p>
          Rebuild a downloaded .tar in a fresh local compiler. Compare the
          source, project fonts, assets, page sizes and selectable text against
          the current proof. Images are checked by file hash. No project data
          leaves this device.
        </p>
        <label>
          Recovery archive{" "}
          <input
            type="file"
            accept=".tar"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) verify(file);
            }}
          />
        </label>
        {busy && <p role="status">Rebuilding the archive…</p>}
        {error && <p role="alert">{error}</p>}
        {report && (
          <>
            <p role="status">
              {report.revision !== project.revision()
                ? "Project changed during review. Verify again."
                : report.issues.length
                  ? "Review differences before sharing."
                  : "Archive matches the current source and proof checks."}
            </p>
            <p>
              {report.files} source files · {report.pages} pages ·{" "}
              {report.versions} saved versions
            </p>
            <p>Project fonts · {report.fonts.join(", ") || "None included"}</p>
            <ul>
              {[...report.issues, ...report.warnings].map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </>
        )}
        <button type="button" onClick={close}>
          {busy ? "Cancel" : "Close"}
        </button>
      </section>
    </div>
  );
}
