import type { PortableHistory } from "../project-backup.js";
import { normalizeImportedBinaries, type ImportedBinary } from "../binary-files.js";
import type { RefObject } from "react";
import type { LatexProjectReport, ProjectTextFile } from "@galley/agent";
import { summarizeDroppedPaths, toSafeProjectFiles } from "./import-project.js";
import type { BackupProject } from "./native-project-import.js";
import { plural, statusCount, ui, uiFill } from "../ui-locale.js";
import { Notice } from "./Notice.js";
import "./import-project.css";

/** The result of unpacking + migrating a project zip, held for review. */
export interface ProjectImport {
  portableHistory?: PortableHistory;
  files: ProjectTextFile[];
  binaryFiles: ImportedBinary[];
  report: LatexProjectReport;
  mainPath: string | null;
  /** The picked zip's filename, carried so the new project can be named after it. */
  filename: string;
}

export interface ProjectImportBodyProps {
  projectImport: ProjectImport | null;
  /** The projects to choose from, when the picked file is a backup of several. */
  backup: BackupProject[] | null;
  zipError: string | null;
  unpacking: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onPickZip: (file: File) => void | Promise<void>;
  onPickBackupProject: (project: BackupProject) => void | Promise<void>;
  onClear: () => void;
  onAccept: () => void;
}

/** Count outcomes by action for the headline summary. */
function summarizeOutcomes(report: LatexProjectReport): Record<string, number> {
  const counts: Record<string, number> = {
    converted: 0,
    passthrough: 0,
    skipped: 0,
    asset: 0,
  };
  for (const o of report.outcomes)
    counts[o.action] = (counts[o.action] ?? 0) + 1;
  return counts;
}

export function ProjectImportBody({
  projectImport,
  backup,
  zipError,
  unpacking,
  fileInputRef,
  onPickZip,
  onPickBackupProject,
  onClear,
  onAccept,
}: ProjectImportBodyProps) {
  return (
    <div className="import-project" data-testid="import-project">
      <p className="import-project-hint">
        {ui(
          "Import an Accapo source bundle (.tar) or an Overleaf / LaTeX project (.zip). Native Typst and validated workbench records are preserved; LaTeX is converted. Review every file before Accept creates a new project.",
        )}
      </p>

      <div className="authoring-actions">
        <button
          type="button"
          className="authoring-primary import-project-pick"
          data-testid="import-project-pick"
          disabled={unpacking}
          onClick={() => fileInputRef.current?.click()}
        >
          {ui(unpacking ? "Unpacking…" : "Choose .zip or .tar…")}
        </button>
        <input
          ref={fileInputRef as RefObject<HTMLInputElement>}
          type="file"
          accept=".zip,.tar,application/zip,application/x-tar"
          data-testid="import-project-file"
          disabled={unpacking}
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Choosing the same archive again must count as a change.
            e.target.value = "";
            if (file) void onPickZip(file);
          }}
        />
        {(projectImport || backup) && (
          <button
            type="button"
            className="authoring-secondary"
            data-testid="import-project-clear"
            onClick={onClear}
          >
            {ui("Clear")}
          </button>
        )}
      </div>

      {zipError && (
        <Notice
          severity="error"
          testId="import-project-error"
          message={zipError}
        />
      )}

      {backup && (
        <div role="group" aria-label={ui("Projects in this backup")}>
          <p className="import-project-hint">
            {ui("This backup holds {projects}. Choose one to import.").replace(
              "{projects}",
              statusCount(backup.length, "project"),
            )}
          </p>
          <div className="authoring-actions import-backup-projects">
            {backup.map((project, i) => (
              <button
                key={i}
                type="button"
                className="authoring-secondary"
                disabled={unpacking}
                onClick={() => void onPickBackupProject(project)}
              >
                {project.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {projectImport && (
        <ProjectReport projectImport={projectImport} onAccept={onAccept} />
      )}
    </div>
  );
}

function AssetList({
  assets,
}: {
  assets: LatexProjectReport["assets"];
}) {
  return (
    <ul>
      {assets.map((a) => (
        <li key={a.path}>
          <code>{a.path}</code>
          {a.referencedBy.length > 0 &&
            ` · ${ui("referenced by {files}").replace("{files}", () => a.referencedBy.join(", "))}`}
        </li>
      ))}
    </ul>
  );
}

function ProjectReport({
  projectImport,
  onAccept,
}: {
  projectImport: ProjectImport;
  onAccept: () => void;
}) {
  const { files, report, mainPath, binaryFiles } = projectImport;
  const counts = summarizeOutcomes(report);
  // The SAME VFS gate the create step applies at Accept time, run at review time
  // so the headline + Accept counts are honest about what will land — and the
  // dropped paths are grouped by reason BEFORE the user accepts.
  const kept = toSafeProjectFiles(files, report).kept;
  const droppedGroups = summarizeDroppedPaths(files, report, binaryFiles);
  const keptBinaries = normalizeImportedBinaries(binaryFiles);
  const referencedBy = new Map(
    report.assets.map((asset) => [asset.path, asset.referencedBy]),
  );
  const archived = new Set(report.outcomes.map((o) => o.sourcePath));
  const missingAssets = report.assets.filter(({ path }) => !archived.has(path));
  const droppedCount = droppedGroups.reduce((n, g) => n + g.paths.length, 0);
  return (
    <div className="import-project-report" data-testid="import-project-report">
      {kept.some((file) => file.path === "/.galley/instructions") && <details open data-testid="import-instructions-review"><summary>{ui("Agent instructions from this archive — imported when you Accept")}</summary><pre>{files.find((file) => file.path === "/.galley/instructions")?.text}</pre></details>}
      <div
        className="import-project-summary"
        data-testid="import-project-summary"
      >
        {projectImport.portableHistory?.collaboration && (
          <p data-testid="import-collaboration-summary">
            {uiFill(
              "Importing restores {n} comment threads, quoted text and authorship. Names and author IDs come from this archive and are unverified.",
              { n: projectImport.portableHistory.collaboration.threads.length },
            )}
          </p>
        )}
        {projectImport.portableHistory && projectImport.portableHistory.versions.length > 0 && <p data-testid="import-history-summary">{uiFill("Includes {n} named versions and their historical assets. Importing uses additional local storage.", { n: projectImport.portableHistory.versions.length })}</p>}
        <strong>{plural(kept.length, "1 file ready", "{n} files ready")}</strong>
        {" · "}
        {[
          ui("{n} converted").replace("{n}", String(counts.converted)),
          ui("{n} passed through").replace("{n}", String(counts.passthrough)),
          ui("{n} skipped").replace("{n}", String(counts.skipped)),
          plural(
            keptBinaries.length,
            "1 image or other file",
            "{n} images and other files",
          ),
        ].join(" · ")}
        {mainPath && (
          <>
            {" "}
            · {ui("main")} <code>{mainPath}</code>
          </>
        )}
      </div>

      {droppedGroups.length > 0 && (
        <details
          className="authoring-report"
          data-testid="import-project-dropped"
          open
        >
          <summary>
            {plural(
              droppedCount,
              "1 path won't be imported",
              "{n} paths won't be imported",
            )}
          </summary>
          {droppedGroups.map((g) => (
            <div
              key={g.reason}
              className="import-dropped-group"
              data-testid="import-project-dropped-group"
              data-reason={g.reason}
            >
              <p className="import-dropped-label">{ui(g.label)}</p>
              <ul>
                {g.paths.map((p) => (
                  <li key={p} data-testid="import-project-dropped-path">
                    <code>{p}</code>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}

      <details
        className="authoring-report"
        data-testid="import-project-outcomes"
        open
      >
        <summary>{ui("Per-file outcomes")}</summary>
        <ul>
          {report.outcomes.map((o, i) => (
            <li key={i} data-testid="import-project-outcome">
              <code>{o.action}</code> · {o.sourcePath}
              {o.outputPath && o.outputPath !== o.sourcePath
                ? ` → ${o.outputPath}`
                : ""}
              {o.orphaned ? ` (${ui("orphaned")})` : ""}
              {o.note ? ` — ${o.note}` : ""}
            </li>
          ))}
        </ul>
      </details>

      {report.unconverted.length > 0 && (
        <details
          className="authoring-report"
          data-testid="import-project-unconverted"
        >
          <summary>
            {plural(
              report.unconverted.length,
              "1 construct not fully converted",
              "{n} constructs not fully converted",
            )}
          </summary>
          <ul>
            {report.unconverted.map((u, i) => (
              <li key={i}>
                <code>{u.kind}</code> · {u.path}{" "}
                {uiFill("line {n}", { n: u.line })}: {u.snippet}
              </li>
            ))}
          </ul>
        </details>
      )}

      {report.unresolvedIncludes.length > 0 && (
        <details
          className="authoring-report"
          data-testid="import-project-unresolved"
        >
          <summary>
            {plural(
              report.unresolvedIncludes.length,
              "1 unresolved include",
              "{n} unresolved includes",
            )}
          </summary>
          <ul>
            {report.unresolvedIncludes.map((u, i) => (
              <li key={i}>
                {u.from} {uiFill("line {n}", { n: u.line })}: <code>{u.target}</code> ({u.reason})
              </li>
            ))}
          </ul>
        </details>
      )}

      {keptBinaries.length > 0 && (
        <details
          className="authoring-report"
          data-testid="import-project-assets"
        >
          <summary>
            {plural(
              keptBinaries.length,
              "1 image or other file included",
              "{n} images and other files included",
            )}
          </summary>
          <AssetList
            assets={keptBinaries.map(({ path }) => ({
              path,
              referencedBy: referencedBy.get(path) ?? [],
            }))}
          />
        </details>
      )}

      {missingAssets.length > 0 && (
        <details
          className="authoring-report"
          data-testid="import-project-missing-assets"
        >
          <summary>
            {plural(
              missingAssets.length,
              "1 referenced image missing from the archive",
              "{n} referenced images missing from the archive",
            )}
          </summary>
          <AssetList assets={missingAssets} />
        </details>
      )}

      {report.warnings.length > 0 && (
        <details
          className="authoring-report"
          data-testid="import-project-warnings"
          open
        >
          <summary>
            {plural(report.warnings.length, "1 warning", "{n} warnings")}
          </summary>
          <ul>
            {report.warnings.map((w, i) => (
              <li key={i}>
                <code>{w.kind}</code>: {w.message}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="authoring-actions">
        <button
          type="button"
          className="authoring-primary"
          data-testid="import-project-accept"
          disabled={kept.length === 0}
          onClick={onAccept}
        >
          {ui("Create project with {files}").replace(
            "{files}",
            statusCount(kept.length + keptBinaries.length, "file"),
          )}
        </button>
      </div>
    </div>
  );
}
