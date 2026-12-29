import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isReservedProjectPath,
  type Project,
  type ProjectInput,
} from "@galley/shared";
import { MAX_PROJECT_NAME_LENGTH } from "../create-library-project.js";
import { IdbVersionStore, type VersionMetadata } from "../idb-version-store.js";
import {
  assertLibraryOwner,
  duplicateLibraryProject,
  duplicateName,
  exportLibraryProjects,
  loadLibrarySource,
  type ProjectAction,
} from "../library-project-action.js";
import { currentRoute } from "../router.js";
import { readSavedProjectSnapshot } from "../saved-project-text.js";
import { SaveTemplate } from "./TemplateShelf.js";
import "./library-project-action.css";

export { exportLibraryProjects, type ProjectAction };

const titles: Record<ProjectAction, string> = {
  duplicate: "Duplicate project",
  export: "Export project",
  template: "Save as template",
  details: "Project details",
  history: "Version history",
  share: "Share project",
};

interface Props {
  project: Project;
  action: ProjectAction;
  userId: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}

export function LibraryProjectAction({
  project,
  action,
  userId,
  onClose,
  onOpen,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(() => duplicateName(project.name));
  const [source, setSource] = useState<ProjectInput>();
  const [versions, setVersions] = useState<VersionMetadata[]>();
  const [files, setFiles] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const projectId = project.id;
  // Server-copy updates can replace the opener while the user is reviewing
  // a template. Never restart that review just because the callback changed.
  const opener = useRef(onOpen);
  useEffect(() => {
    opener.current = onOpen;
  }, [onOpen]);

  // Close before React removes the dialog, or the opener does not get focus back.
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (action === "template") {
        const input = await loadLibrarySource(project, userId);
        if (!cancelled) setSource(input);
      } else if (
        action === "history" ||
        action === "details" ||
        action === "share"
      ) {
        await assertLibraryOwner(project, userId);
        if (cancelled) return;
        if (action === "share") {
          opener.current(projectId);
          const route = currentRoute();
          if (route.kind === "project" && route.id === projectId) {
            window.history.replaceState(
              { ...window.history.state, accapoShareProject: projectId },
              "",
            );
          }
        } else if (action === "history") {
          const rows = await new IdbVersionStore().listVersionMetadata(
            projectId,
          );
          if (!cancelled) setVersions(rows.reverse());
        } else {
          const saved = await readSavedProjectSnapshot(projectId);
          if (!saved.ok) throw Error(saved.reason);
          const { files, binaryFiles = [] } = saved.snapshot;
          if (!cancelled)
            setFiles(
              [...files, ...binaryFiles]
                .filter(
                  (file) => !file.deleted && !isReservedProjectPath(file.path),
                )
                .map((file) => file.path)
                .sort(),
            );
        }
      }
    }
    void load().catch((e) => {
      if (!cancelled)
        setError(
          e instanceof Error ? e.message : "Open this project and try again.",
        );
    });
    return () => {
      cancelled = true;
    };
  }, [action, project, userId, projectId]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action === "duplicate") {
        await duplicateLibraryProject(project, userId, name);
      } else {
        await exportLibraryProjects([project]);
        onClose();
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Check the project’s local files and try again.",
      );
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="library-project-action"
      aria-labelledby="library-action-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header>
        <div>
          <h2 id="library-action-title">{titles[action]}</h2>
          <bdi>{project.name}</bdi>
        </div>
        <button
          type="button"
          className="library-action-close"
          aria-label="Close"
          disabled={busy}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {action === "duplicate" || action === "export" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {action === "duplicate" ? (
            <>
              <label>
                New project name
                <input
                  autoFocus
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  onFocus={(event) => event.target.select()}
                  maxLength={MAX_PROJECT_NAME_LENGTH}
                  disabled={busy}
                  required
                />
              </label>
              <p>
                Copy the source and assets into a new project in this browser
                only. History, sharing and AI settings stay with the original.
              </p>
            </>
          ) : (
            <p>
              Download a recovery archive with source files, images, fonts,
              project settings and named versions saved in this browser.
            </p>
          )}
          <footer>
            <button
              type="button"
              className="library-action"
              onClick={onClose}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="library-action library-action-primary"
              type="submit"
              disabled={busy || (action === "duplicate" && !name.trim())}
            >
              {busy
                ? "Preparing…"
                : action === "duplicate"
                  ? "Create copy"
                  : "Download backup"}
            </button>
          </footer>
        </form>
      ) : action === "template" ? (
        source ? (
          <SaveTemplate source={source} initiallyOpen />
        ) : null
      ) : action === "history" && versions ? (
        <>
          <p>
            Versions saved in this browser. Open Version history in the editor
            to compare or restore.
          </p>
          {versions.length ? (
            <ol>
              {versions.map((v) => (
                <li key={v.id}>
                  <strong>{v.name}</strong>
                  {v.createdAt !== undefined && (
                    <small>{new Date(v.createdAt).toLocaleString()}</small>
                  )}
                  {v.message && <p>{v.message}</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p>No saved versions yet.</p>
          )}
        </>
      ) : action === "details" && files ? (
        <>
          <dl>
            {project.updatedAt != null && (
              <>
                <dt>Last edited</dt>
                <dd>{new Date(project.updatedAt).toLocaleString()}</dd>
              </>
            )}
            {project.tags?.length ? (
              <>
                <dt>Tags</dt>
                <dd>{project.tags.join(", ")}</dd>
              </>
            ) : null}
            <dt>Files in this browser</dt>
            <dd>{files.length}</dd>
          </dl>
          <ul>
            {files.map((path) => (
              <li key={path}>
                <bdi>{path}</bdi>
              </li>
            ))}
          </ul>
        </>
      ) : !error ? (
        <p role="status">Opening…</p>
      ) : null}
      {action === "template" && !source && !error ? (
        <p role="status">Preparing files…</p>
      ) : null}
      {error && <p role="alert">{error}</p>}
      {!error && (action === "history" || action === "details") && (
        <footer>
          <button
            type="button"
            className="library-action library-action-primary"
            onClick={() => onOpen(projectId)}
          >
            Open project
          </button>
        </footer>
      )}
    </dialog>
  );
}
