import {
  readBackupProjects,
  readProjectArchive,
  type BackupProject,
} from "./native-project-import.js";
import { useEffect, useRef, useState } from "react";
import type { LatexProjectReport, ProjectTextFile } from "@galley/agent";
import { archiveTooLarge, ZipImportError, MAX_ZIP_BYTES } from "./import-project.js";
import {
  ProjectImportBody,
  type ProjectImport,
} from "./project-import-review.js";
import { importProjectFromZip } from "../import-create.js";
import { ui } from "../ui-locale.js";
import { useFocusTrap } from "./use-focus-trap.js";
import "./authoring-panels.css";
import "./import-project.css";

/**
 * Import a project (.zip) from the **Projects page** (project-model redesign §3,
 * relocated here from the document's Insert menu — a zip is usually a whole
 * project, not a snippet). Pick an Overleaf/LaTeX `.zip`, review the honest
 * per-file migration report, and Accept to create a NEW project from the
 * converted tree (named after the zip) and navigate to it.
 *
 * Self-contained + modal: it owns the zip-pick/review state and reuses the
 * shared `ProjectImportBody` review UI; Accept defaults to the real
 * `importProjectFromZip` (create + navigate), injectable for tests.
 */
export interface ProjectImportPanelProps {
  open: boolean;
  onClose: () => void;
  /** Create the project from the reviewed tree. Defaults to the real flow. */
  onImport?: (
    files: ProjectTextFile[],
    report: LatexProjectReport,
    filename: string,
    mainPath: string | null,
    binaryFiles: ProjectImport["binaryFiles"],
    portableHistory?: ProjectImport["portableHistory"],
  ) => boolean | Promise<boolean>;
}

export function ProjectImportPanel({
  open,
  onClose,
  onImport = importProjectFromZip,
}: ProjectImportPanelProps) {
  const [projectImport, setProjectImport] = useState<ProjectImport | null>(
    null,
  );
  const [backup, setBackup] = useState<BackupProject[] | null>(null);
  const [dropping, setDropping] = useState(false);
  const [zipError, setZipError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [unpacking, setUnpacking] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, open);
  useEffect(() => {
    if (open) {
      dialogRef.current
        ?.querySelector<HTMLButtonElement>(
          '[data-testid="import-project-pick"]',
        )
        ?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (!saving && e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, saving]);

  if (!open) return null;

  const reset = () => {
    setProjectImport(null);
    setBackup(null);
    setZipError(null);
  };

  // Unpack a picked .zip → run importLatexProject → hold the result for review.
  // Honest failure: a typed ZipImportError surfaces its message; nothing lands
  // until the user Accepts. (Same logic the document Insert panel used to run.)
  const unpack = async (task: () => Promise<void>) => {
    setUnpacking(true);
    setZipError(null);
    setProjectImport(null);
    try {
      await task();
    } catch (err) {
      const msg =
        err instanceof ZipImportError
          ? `${ui("Could not import this project archive:")} ${ui(err.message)}`
          : err instanceof Error
            ? ui(err.message)
            : String(err);
      setZipError(msg);
    } finally {
      setUnpacking(false);
    }
  };
  const review = async (bytes: ArrayBuffer | Uint8Array, filename: string) => {
    const result = await readProjectArchive(bytes, filename);
    setProjectImport({
      files: result.files,
      binaryFiles: result.binaryFiles,
      report: result.report,
      mainPath: result.mainPath,
      filename,
      ...(result.portableHistory ? { portableHistory: result.portableHistory } : {}),
    });
  };
  const onPickZip = (file: File) =>
    unpack(async () => {
      setBackup(null);
      const projects = /\.tar$/i.test(file.name)
        ? await readBackupProjects(file)
        : null;
      if (projects) return setBackup(projects);
      // Cap the RAW file BEFORE reading it into memory — a multi-GB pick would
      // OOM/freeze the tab in `file.arrayBuffer()` before any cap could apply.
      if (file.size > MAX_ZIP_BYTES) throw archiveTooLarge(file.size);
      await review(await file.arrayBuffer(), file.name);
    });
  // The new project is named after the file, which cannot hold a slash.
  const onPickBackupProject = ({ name, bytes }: BackupProject) =>
    unpack(() => review(bytes, `${name.replace(/[/\\]/g, "-")}.tar`));

  const onAccept = () => {
    if (!projectImport || saving) return;
    setSaving(true);
    setZipError(null);
    // Creating the new project is async (registry write + navigate). On success
    // the host navigates away (this page unmounts); on failure surface the error
    // and stay put so a half-created project is never opened.
    void (async () => {
      try {
        const ok = await onImport(
          projectImport.files,
          projectImport.report,
          projectImport.filename,
          projectImport.mainPath,
          projectImport.binaryFiles,
          projectImport.portableHistory,
        );
        if (ok) {
          reset();
          onClose();
        }
      } catch (err) {
        setZipError(err instanceof Error ? ui(err.message) : String(err));
      } finally {
        setSaving(false);
      }
    })();
  };

  return (
    <div
      className="authoring-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={ui("Import a project")}
      data-testid="project-import-panel"
      onClick={saving ? undefined : onClose}
      // A file dropped next to the panel would replace the whole app.
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setDropping(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropping(false);
        const file = e.dataTransfer.files[0];
        if (file && !saving && !unpacking) void onPickZip(file);
      }}
    >
      <div
        ref={dialogRef}
        className="authoring-panel"
        data-dropping={dropping || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="authoring-header">
          <h2 className="authoring-title">{ui("Import a project")}</h2>
          <button
            type="button"
            className="authoring-close"
            aria-label={ui("Close")}
            disabled={saving}
            onClick={saving ? undefined : onClose}
          >
            ✕
          </button>
        </header>
        <div className="authoring-body">
          <details data-testid="import-decision-guide">
            <summary>{ui("Choose the right import path")}</summary>
            <p>
              {ui(
                "Overleaf or LaTeX project: choose a ZIP here, review each converted file and warnings, then Accept to create a new project. Conversion is local and may require manual repairs.",
              )}
            </p>
            <p>
              {ui(
                "Single Markdown or LaTeX passage: open a document and use Insert → Import. Existing Typst sources: add files to the project. Images and PDFs: use the Files dock upload action; uploading an asset does not convert it into editable prose.",
              )}
            </p>
            <p>
              {ui(
                "Keep the original archive. Review the compiled document after import, especially equations, bibliography and unsupported commands.",
              )}
            </p>
          </details>
          {saving && <p role="status">{ui("Saving project and assets…")}</p>}
          <fieldset disabled={saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <ProjectImportBody
            projectImport={projectImport}
            backup={backup}
            zipError={zipError}
            unpacking={unpacking}
            fileInputRef={fileInputRef}
            onPickZip={onPickZip}
            onPickBackupProject={onPickBackupProject}
            onClear={reset}
            onAccept={onAccept}
          />
          </fieldset>
        </div>
      </div>
    </div>
  );
}
