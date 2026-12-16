import {TemplateShelf} from "./TemplateShelf.js";
import {reading, requestReviews} from "../portable-receipt.js";
import { ui, uiLocale, projectCollator, projectSearchKey } from "../ui-locale.js";
import { initialSampleId } from "../durable-seed.js";
import {
  applyLibraryBulkAction,
  readLibraryViews,
  type BulkProgress,
  type LibrarySavedView,
} from "../library-bulk.js";
import { hostedStorageEnabled } from "../blob-session.js";
import {deletionIntent, pendingProjectDeletions, journalAvailable, recordDeletion, finishDeletion, finishRemoteDeletion, type DeletionIntent} from "../project-deletion.js";
import {downloadBytes} from "../download.js";
import { OfflinePreparation } from "./OfflinePreparation.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project, ProjectId, ProjectStore, UserId } from "@galley/shared";
import { ProjectImportPanel } from "./ProjectImportPanel.js";
import { TemplatePicker } from "./TemplatePicker.js";
import { EINSTEIN_TEMPLATE_ID, BLANK_TEMPLATE_ID } from "../templates/index.js";
import { createProject, einsteinSeed, blankSeed } from "../project-create.js";
import {
  JOURNAL_DEMO_ID,
  loadJournalDemoFonts,
} from "../demo/journal-layouts.js";
import { createProjectWithBinaries } from "../import-create.js";
import type { ProjectTemplate } from "../templates/index.js";
import { AccountChip } from "./AccountChip.js";
import type { AuthUser } from "../auth-gate.js";
import { connectedElsewhere } from "../hosted-connector.js";
import { libraryOwnerScope, localEditTime } from "../library-activity.js";
import { loadLibraryThumbnail } from "../library-thumbnail.js";
import {
  isSearchDeviceOnly,
  listAccountLocalOnlyForSearch,
  rememberSearchDeviceOnly,
} from "../server-copy.js";
import { SemanticSearchPanel } from "./SemanticSearchPanel.js";
import "./library.css";

/**
 * Project library / dashboard shell (roadmap #12.3 + #12.4) — the "home" that
 * lists many projects, creates new ones, opens, deletes, and now **organizes**:
 * free-form colored tags, a title/tag search box, a tag filter, and archive /
 * trash (soft-delete via the `archived` metadata flag — NEVER a CRDT destroy).
 *
 * INJECTION-ONLY: the `ProjectStore` and the local `userId` arrive via props, and
 * `onOpen` is supplied by the host (main.tsx routes `?library=1` → this and mounts
 * the project shell on open). The component never imports a concrete store, never
 * touches routing, and has no module-scope side effects — so it is unit-testable
 * with an in-memory store. The non-trivial pieces (load ordering, name validation,
 * tag collection, filtering, tag color) are factored into the pure helpers below
 * and covered directly (the unit gate is Node-env, no DOM).
 *
 * The Projects page is the app's landing surface, so the device-generic actions
 * that are NOT document-scoped live here: **Import project** (a zip is usually a
 * whole project) and **Settings** (device/account preferences).
 */
export interface LibraryAppProps {
  store: ProjectStore;
  userId: UserId;
  onOpen: (projectId: ProjectId) => void;
  /** Open the device-scoped settings surface (`/settings`). Optional for tests. */
  onOpenSettings?: () => void;
  recovery?: {
    list(): Promise<Project[]>;
    recover(project: Project): Promise<void>;
  };
  /**
   * The signed-in auth user (auth-on deployments only). When present, an
   * AccountChip is rendered in the header alongside the settings button.
   * Omit (or pass `undefined`) for auth-off/local-first runs; the header is
   * byte-for-byte the same as before (no chip).
   */
  user?: AuthUser;
  /**
   * The signed-in person's connected projects (hosted connector, ADR-0034).
   * Those this device does not hold are listed apart and open through
   * `onOpenConnected`, from their server copy. Omitted where the connector is off.
   */
  connected?: readonly { projectId: string; name?: string }[];
  onOpenConnected?: (projectId: string) => void;
  /**
   * Server copies (ADR-0035), on a deployment that keeps them. Omitted where
   * it keeps none: the page then says projects live in this browser only.
   */
  serverCopies?: LibraryServerCopies;
  /** Confirm project access has been revoked before removing its local entry. */
  beforeDelete?: (projectId: ProjectId) => Promise<string | null>;
  /** Called after a project was deleted, to drop what this browser held for it. */
  onDeleted?: (projectId: ProjectId) => void | Promise<void>;
  deletionPending?: readonly string[];
}

/** Where a held project's content is, as its card says it. */
export type ServerCopyState =
  | "server"
  | "uploading"
  | "unconfirmed"
  | "assets"
  | "local";

/**
 * The library's view of the account's server copies. Each action resolves to
 * null on success or to a sentence to show the person.
 */
export interface LibraryServerCopies {
  verifyRetainedServer?: (project:Project)=>Promise<boolean>;
  /** The account's replicas on the server; null until the server answered. */
  copies:
    | readonly {
        projectId: string;
        name?: string;
        kind: "copy" | "connector";
      }[]
    | null;
  /** Known states of the projects this browser holds. */
  states: ReadonlyMap<string, ServerCopyState>;
  isLocalOnly: (projectId: string) => boolean;
  /** Opt a project out of (or back into) its server copy. */
  setLocalOnly: (
    project: { id: string; name: string },
    localOnly: boolean,
  ) => Promise<string | null>;
  /** Write a project this browser does not hold into it, from the server copy. */
  restore: (copy: {
    projectId: string;
    name?: string;
  }) => Promise<
    { status: "restored" | "incomplete" } | { status: "failed"; error: string }
  >;
  /** Erase a project's server copy, ahead of deleting the project. */
  erase: (projectId: string) => Promise<string | null>;
  cancelUpload?: (projectId: string) => void;
}

const SERVER_COPY_LABELS: Record<ServerCopyState, string> = {
  server: "Saved on this server",
  uploading: "Uploading",
  unconfirmed: "Server copy unconfirmed",
  assets: "Asset copy incomplete",
  local: "Only in this browser",
};

type ProjectOrder = "recent" | "name";

export function sortProjects(
  projects: readonly Project[],
  order: ProjectOrder = "recent",
): Project[] {
  return [...projects].sort((a, b) => {
    if (order === "recent") {
      const difference =
        (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
      if (difference) return difference;
    }
    const byName = projectCollator.compare(a.name, b.name);
    if (byName) return byName;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Normalize a raw name-input value into a creatable project name, or `null` when
 * it is blank (so the form can't create unnamed projects). Pure — covered by
 * tests. Reused to normalize a raw tag (same blank-rejecting rule).
 */
export function normalizeProjectName(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * The full set of tags across projects, de-duplicated and sorted (locale-aware).
 * Drives the tag-filter row. Pure — covered by tests.
 */
export function collectTags(projects: readonly Project[]): string[] {
  const set = new Set<string>();
  for (const p of projects) for (const t of p.tags ?? []) set.add(t);
  return [...set].sort((a, b) => a.localeCompare(b));
}

/**
 * A stable, deterministic display color for a tag, derived purely from its text
 * (so the SAME tag is always the same color, with no persisted color map — an
 * Architect ruling: don't widen the store contract for cosmetics). FNV-ish hash
 * → an HSL hue; saturation/lightness fixed for legible chips on paper. Pure.
 */
export function tagColor(tag: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < tag.length; i++) {
    h ^= tag.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `hsl(${h % 360} 52% 42%)`;
}

/** Relative metadata uses the stored edit time; covers never invent compiled page counts. */
export function formatProjectUpdatedLabel(
  timestamp: number,
  now = Date.now(),
): string {
  const seconds = Math.max(0, (now - timestamp) / 1000);
  if (seconds < 60) return ui("Edited just now");
  const edited = (when: string) => ui("Edited {when}").replace("{when}", when);
  const relative = new Intl.RelativeTimeFormat(uiLocale, { numeric: "auto" });
  if (seconds < 3600)
    return edited(relative.format(-Math.floor(seconds / 60), "minute"));
  if (seconds < 86400)
    return edited(relative.format(-Math.floor(seconds / 3600), "hour"));
  if (seconds < 2592000)
    return edited(relative.format(-Math.floor(seconds / 86400), "day"));
  return edited(new Date(timestamp).toLocaleDateString(uiLocale, { month: "short", day: "numeric", year: "numeric" }));
}

/** Filter inputs for the visible project list. */
export interface LibraryFilter {
  /** Substring matched (case-insensitive) against the name OR any tag. */
  query: string;
  /** When non-null, only projects carrying this exact tag. */
  tag: string | null;
  /** When false, archived projects are hidden (soft-deleted). */
  showArchived: boolean;
}

/**
 * Apply the search box + tag filter + archived toggle to a project list. Pure —
 * covered by tests. Order-preserving (callers pre-sort).
 */
export function filterProjects(
  projects: readonly Project[],
  filter: LibraryFilter,
): Project[] {
  const q = projectSearchKey(filter.query.trim());
  return projects.filter((p) => {
    if (!filter.showArchived && p.archived === true) return false;
    if (filter.tag !== null && !(p.tags ?? []).includes(filter.tag))
      return false;
    if (q.length > 0) {
      const inName = projectSearchKey(p.name).includes(q);
      const inTags = (p.tags ?? []).some((t) =>
        projectSearchKey(t).includes(q),
      );
      if (!inName && !inTags) return false;
    }
    return true;
  });
}

function ProjectThumbnail({ id, scope }: { id: string; scope: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let disposed = false;
    let url: string | undefined;
    void loadLibraryThumbnail(id, scope)
      .then((png) => {
        if (!disposed && png) {
          url = URL.createObjectURL(png);
          setSrc(url);
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, scope]);
  return src ? <img className="library-thumbnail" src={src} alt="" /> : null;
}

function withLocalEdits(list: Project[], scope: string | null): Project[] {
  return list.map((project) => {
    const edited = localEditTime(project.id, scope);
    // Display projection only. Never pass this clock to metadata writes.
    const baseline = project.createdAt ?? project.updatedAt;
    const time = edited || baseline;
    return time === undefined ? project : { ...project, updatedAt: time };
  });
}

export function LibraryApp({
  store,
  userId,
  onOpen,
  onOpenSettings,
  recovery,
  user,
  connected = [],
  onOpenConnected,
  serverCopies,
  beforeDelete,
  onDeleted,
  deletionPending = [],
}: LibraryAppProps) {
  // What a server-copy action or a refused delete has to tell the person.
  const scope = useMemo(() => libraryOwnerScope(), []);
  const [notice, setNotice] = useState<string | null>(null);
  const [recoverable, setRecoverable] = useState<Project[] | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const createInProgress = useRef(false);
  const [order, setOrder] = useState<ProjectOrder>("recent");
  const [importing, setImporting] = useState(false);

  // #12.4 organize controls.
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [bulkTag, setBulkTag] = useState("");
  const [bulkProgress, setBulkProgress] = useState<BulkProgress | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmBulkArchive, setConfirmBulkArchive] = useState(false);
  const viewsKey = `galley.library.views.${userId}`;
  const [savedViews, setSavedViews] = useState<LibrarySavedView[]>(() => {
    try {
      return readLibraryViews(localStorage.getItem(viewsKey));
    } catch {
      return [];
    }
  });
  const [viewName, setViewName] = useState("");
  useEffect(() => {
    setSelection(new Set());
    setConfirmBulkArchive(false);
  }, [query, activeTag, showArchived]);

  // Template picker — opens the TemplatePicker overlay; on pick, creates a new
  // project from the chosen template and navigates to it (never replaces anything;
  // there is no "current project" on the Projects page).
  const [sampleId] = useState(() => initialSampleId());
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [menuProjectId, setMenuProjectId] = useState<ProjectId | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (menuProjectId === null) return;
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node))
        setMenuProjectId(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      menuRef.current
        ?.querySelector<HTMLButtonElement>("[data-testid='project-menu']")
        ?.focus();
      setMenuProjectId(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", escape);
    };
  }, [menuProjectId]);

  const handleTemplatePick = useCallback(async (template: ProjectTemplate) => {
    if (template.id === EINSTEIN_TEMPLATE_ID) {
      // Einstein: creates a NEW project with the 1905 demo history, then navigates.
      await createProject(einsteinSeed(), {store, ownerId: userId});
      return;
    }
    if (template.id === BLANK_TEMPLATE_ID) {
      // Blank "Empty project": the catalog card carries no files (its main has
      // nothing to point at), so seed the canonical blank starter (a single
      // `/main.typ`) instead — otherwise the new project's main would dangle
      // and the editor would never settle.
      await createProject(blankSeed(), {store, ownerId: userId});
      return;
    }
    const seed = {
      kind: "blank" as const,
      files: template.files,
      mainPath: template.main,
      demoHistory: false,
      name: template.name,
    };
    if (template.id === JOURNAL_DEMO_ID) {
      // An unavailable face can fall back to the built-in serif and leave the
      // manuscript usable. The regular template path never fetches demo assets.
      const fonts = await loadJournalDemoFonts().catch(() => []);
      await createProjectWithBinaries(seed, fonts);
    } else {
      await createProject(seed, {store, ownerId: userId});
    }
  }, [store, userId]);

  // B11 rename — click-to-edit the project name on its card. `renamingId` is the
  // project currently in edit mode (null = none); `renameValue` is its draft.
  const [renamingId, setRenamingId] = useState<ProjectId | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // Escape cancels — but unmounting the input also fires its `onBlur`, which would
  // otherwise commit. This ref lets the blur handler know a cancel is in flight
  // and skip the write.
  const renameCancelledRef = useRef(false);

  const reload = useCallback(async () => {
    const list = await store.listProjectsForUser(userId);
    setProjects(withLocalEdits(list, scope));
  }, [store, userId, scope]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void store
      .listProjectsForUser(userId)
      .then((list) => {
        if (alive) setProjects(withLocalEdits(list, scope));
      })
      .catch(() => {
        if (alive)
          setNotice(
            "Could not open the project library. Close other Accapo tabs and reload. Your existing projects have not been deleted.",
          );
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [store, userId, scope]);

  const handleCreate = async () => {
    if (createInProgress.current) return;
    createInProgress.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const seed = blankSeed(ui("Untitled project"));
      await createProject(
        {
          ...seed,
          files: [{ path: seed.mainPath, text: "" }],
          focusEditor: true,
        },
        { store, ownerId: userId },
      );
    } catch {
      setNotice(
        "Could not create the project. Check this browser’s available storage and try again.",
      );
    } finally {
      createInProgress.current = false;
      setBusy(false);
    }
  };

  // Inline delete confirm — clicking "Delete" first enters a per-project confirm
  // state (no `window.confirm`). Confirming calls the store; Cancel/Escape aborts.
  const [deleteServerToo, setDeleteServerToo] = useState(false);
  const [canJournal] = useState(journalAvailable);
  const [unverified, setUnverified] = useState(false);
  const [confirmingLocal, setConfirmingLocal] = useState<string|null>(null);
  const [acceptLoss, setAcceptLoss] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] =
    useState<ProjectId | null>(null);

  const handleDelete = useCallback(
    async (id: ProjectId) => {
      if (deletingId !== null) return;
      setNotice(null);
      setDeletingId(id);
      try {
        const project = projects.find((p) => p.id === id);
        if (project?.archived !== true) {
          await store.updateProject(id, {
            archived: true,
            updatedAt: Date.now(),
          });
          setNotice(
            "Moved to trash. Choose Show trash, then Restore to recover this project and its history.",
          );
        } else {
          await store.updateProject(id, {});
          const pending = deletionIntent(id);
          const remote = pending?.remote ?? deleteServerToo;
          let verified = false;
          if (!pending && !remote && serverCopies && !acceptLoss) {
            verified = !!await serverCopies.verifyRetainedServer?.(project);
            if (!verified) {
              setUnverified(true);
              setNotice("No complete server copy was verified. Back up this project first or explicitly confirm permanent loss.");
              return;
            }
          }
          const intent: DeletionIntent = pending ?? {
            remote, phase:"confirmed",
            ...(remote ? {targets:{sharing:!!beforeDelete, replica:!!serverCopies, ...(user ? {account:user.userId} : {})}} : {}),
          };
          if (!pending) recordDeletion(id,intent);
          await finishRemoteDeletion(intent,id,user?.userId,beforeDelete,serverCopies?.erase);
          serverCopies?.cancelUpload?.(id);
          if (pending?.phase !== "registry") {
            recordDeletion(id,{...intent,phase:"local"});
            await onDeleted?.(id);
            recordDeletion(id,{...intent,phase:"registry"});
          }
          await store.deleteProject(id);
          rememberSearchDeviceOnly(id, false);
          finishDeletion(id);
          setNotice(
            remote
              ? "Project permanently deleted from this browser and its server copy, where enabled."
              : verified ? "Local project removed. The server confirmed the retained copy."
                : "Local project permanently deleted. No server copy was verified.",
          );
        }
        setConfirmingDeleteId(null);
        await reload();
      } catch (error) {
        setNotice(
          error instanceof Error
            ? error.message
            : "Deletion did not finish. Retry to complete cleanup.",
        );
      } finally {
        setDeletingId(null);
      }
    },
    [
      beforeDelete,
      onDeleted,
      reload,
      serverCopies,
      store,
      projects,
      deleteServerToo,
      user,
      acceptLoss,
      deletingId,
    ],
  );

  const runBulk = async (
    action: Parameters<typeof applyLibraryBulkAction>[2],
  ) => {
    const targets = action.kind === "tag" ? checked : action.archived ? toTrash : toRestore;
    if (bulkBusy || hiddenCount || !targets.length) return;
    setBulkBusy(true);
    setBulkProgress(null);
    setNotice(null);
    setConfirmBulkArchive(false);
    try {
      const result = await applyLibraryBulkAction(
        store,
        targets.map(project => project.id).filter(id => !deletionIntent(id)),
        action,
        setBulkProgress,
      );
      const updated = result.completed - result.failures.length;
      const summary = `${updated} of ${result.total} selected projects updated.`;
      const failures = result.failures.length
        ? ` ${result.failures.length} failed: ${result.failures.map((f) => `${f.id}: ${f.error}`).join("; ")}`
        : "";
      // Publish completion only when the refreshed cards and their final
      // selection are ready. Keep failed items selected for a retry.
      let refreshWarning = "";
      try {
        await reload();
      } catch {
        refreshWarning = " Reload to refresh this project list.";
      }
      setSelection(new Set(result.failures.map((f) => f.id)));
      setNotice(summary + failures + refreshWarning);
    } finally {
      setBulkBusy(false);
    }
  };
  const [pickedView, setPickedView] = useState("");
  const [previousViews, setPreviousViews] = useState<LibrarySavedView[] | null>(null);
  const writeViews = (next: LibrarySavedView[], undo = false) => {
    try {
      localStorage.setItem(viewsKey, JSON.stringify(next));
      setPreviousViews(undo ? null : savedViews);
      setSavedViews(next);
      setPickedView("");
      setViewName("");
    } catch { setNotice("This browser could not save the view."); }
  };
  const currentView = savedViews.find(view => view.name === pickedView);
  const viewChanged = currentView && (
    currentView.query !== query || currentView.tag !== activeTag ||
    currentView.showArchived !== showArchived || currentView.order !== order
  );
  const applyView = (view: LibrarySavedView) => {
    setQuery(view.query);
    setActiveTag(view.tag);
    setShowArchived(view.showArchived);
    setOrder(view.order);
  };
  const saveView = (rename = false) => {
    const name = viewName.trim();
    const previous = rename && savedViews.find(view => view.name === pickedView);
    if (!name || (rename && !previous)) return;
    if (savedViews.some(view => view.name === name) && !window.confirm("Replace saved view “" + name + "”?")) return;
    writeViews([
      ...savedViews.filter(v => v.name !== name && (!rename || v.name !== pickedView)),
      previous ? {...previous, name} : { name, query, tag: activeTag, showArchived, order },
    ]);
  };

  const handleRestore = async (copy: { projectId: string; name?: string }) => {
    if (serverCopies === undefined || restoringId !== null) return;
    setNotice(null);
    setRestoringId(copy.projectId);
    const result = await serverCopies.restore(copy)
      .catch(() => ({status:"failed" as const, error:"Restore stopped. Check local storage and try again."}))
      .finally(() => setRestoringId(null));
    if (result.status === "failed") setNotice(result.error);
    else if (result.status === "incomplete") {
      await reload();
      setNotice(
        "Text restored. Some images or fonts are missing. Open the project to retry.",
      );
    } else onOpen(copy.projectId);
  };

  const handleSetLocalOnly = async (project: Project, localOnly: boolean) => {
    setNotice(null);
    try { setNotice((await serverCopies?.setLocalOnly(project, localOnly)) ?? null); }
    catch { setNotice("Could not verify the retained copy. Check storage and retry."); }
  };

  // Projects the server holds and this browser does not. With server copies
  // they are restored here; a connector-only deployment opens them as a guest.
  const elsewhere =
    serverCopies !== undefined
      ? connectedElsewhere(serverCopies.copies ?? [], projects)
      : onOpenConnected !== undefined
        ? connectedElsewhere(connected, projects)
        : [];

  const cancelDelete = useCallback(() => {
    const projectId = confirmingDeleteId;
    setConfirmingDeleteId(null);
    requestAnimationFrame(() => {
      const card = [
        ...document.querySelectorAll<HTMLElement>(
          "[data-testid='project-card']",
        ),
      ].find((element) => element.dataset.projectId === projectId);
      card
        ?.querySelector<HTMLButtonElement>("[data-testid='project-menu']")
        ?.focus();
    });
  }, [confirmingDeleteId]);

  const saveMetadata = useCallback(
    async (id: ProjectId, patch: Parameters<typeof store.updateProject>[1]) => {
      try {
        await store.updateProject(id, patch);
      } catch (error) {
        setNotice(
          error instanceof Error && error.message.includes("newer")
            ? "This project needs a newer version of Accapo. Its record was left unchanged."
            : "Could not update this project. Check local storage and try again.",
        );
        return;
      }
      try {
        await reload();
      } catch {
        setNotice("The update was saved. Reload to refresh this project list.");
      }
    },
    [store, reload],
  );

  const handleSetArchived = useCallback(
    async (id: ProjectId, archived: boolean) => {
      await saveMetadata(id, { archived, updatedAt: Date.now() });
    },
    [saveMetadata],
  );

  // B11 — begin / commit / cancel an inline project rename. Commit trims (reusing
  // the blank-rejecting `normalizeProjectName`); a blank or unchanged name simply
  // closes the editor without a write. Persists via the same `updateProject`
  // metadata seam the tag/archive handlers use, then reloads.
  const beginRename = useCallback((project: Project) => {
    renameCancelledRef.current = false;
    setRenamingId(project.id);
    setRenameValue(project.name);
  }, []);

  const cancelRename = useCallback(() => {
    renameCancelledRef.current = true;
    setRenamingId(null);
    setRenameValue("");
  }, []);

  const commitRename = useCallback(
    async (project: Project) => {
      // A cancel (Escape) unmounts the input and fires its blur — skip the write.
      if (renameCancelledRef.current) {
        renameCancelledRef.current = false;
        return;
      }
      const clean = normalizeProjectName(renameValue);
      setRenamingId(null);
      setRenameValue("");
      if (clean === null || clean === project.name) return;
      await saveMetadata(project.id, {
        name: clean,
        updatedAt: Date.now(),
      });
    },
    [renameValue, saveMetadata],
  );

  const handleAddTag = useCallback(
    async (project: Project, raw: string) => {
      const tag = normalizeProjectName(raw);
      if (tag === null) return;
      const tags = project.tags ?? [];
      if (tags.includes(tag)) return;
      await saveMetadata(project.id, {
        tagAction: {kind: "add", tag},
        updatedAt: Date.now(),
      });
    },
    [saveMetadata],
  );

  const handleRemoveTag = useCallback(
    async (project: Project, tag: string) => {
      await saveMetadata(project.id, {
        tagAction: {kind: "remove", tag},
        updatedAt: Date.now(),
      });
    },
    [saveMetadata],
  );

  const allTags = useMemo(() => collectTags(projects), [projects]);
  const visible = useMemo(
    () =>
      sortProjects(
        filterProjects(projects, { query, tag: activeTag, showArchived }),
        order,
      ),
    [projects, query, activeTag, showArchived, order],
  );
  const trashCount = projects.filter(project => project.archived).length;
  const available = projects.length - (showArchived ? 0 : trashCount);
  const pendingIds = new Set(pendingProjectDeletions());
  const eligible = visible.filter(project => !pendingIds.has(project.id));
  const checked = eligible.filter(project => selection.has(project.id));
  const toTrash = checked.filter(p => !p.archived);
  const toRestore = checked.filter(p => p.archived);
  const hiddenCount = selection.size - checked.length;
  const filtering = query.trim().length > 0 || activeTag !== null;
  const searchView = useMemo(() => user ? visible.filter(project =>
    project.ownerId === userId && !project.ownerGroupId &&
    localEditTime(project.id, "account:" + user.userId) > 0 &&
    !isSearchDeviceOnly(project.id)
  ) : [], [visible, user?.userId, userId]);

  return (
    <section
      className="library"
      data-testid="library"
      aria-label={ui("Project library")}
    >
      <div className="library-topbar">
        <div className="brand product-wordmark library-brand">Accapo</div>
        <div className="library-topbar-actions">
          <button
            type="button"
            className="library-back"
            data-testid="library-back"
            aria-label={ui("Back")}
            title={ui("Back")}
            onClick={() => window.history.back()}
          >
            ←
          </button>
          {onOpenSettings && (
            <button
              type="button"
              className="library-action library-settings"
              data-testid="library-settings"
              title={ui("Settings")}
              aria-label={ui("Settings")}
              onClick={onOpenSettings}
            >
              <svg
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="m9.4 3-.6 2.1-1.7 1L5 5.6 3 9l1.5 1.6v2.8L3 15l2 3.4 2.1-.5 1.7 1 .6 2.1h4.2l.6-2.1 1.7-1 2.1.5 2-3.4-1.5-1.6v-2.8L20 9l-2-3.4-2.1.5-1.7-1-.6-2.1Z" />
                <circle cx="11.5" cy="12" r="3" />
              </svg>
            </button>
          )}
          {user && (
            <AccountChip
              user={user}
              {...(onOpenSettings ? { onOpenSettings } : {})}
            />
          )}
        </div>
      </div>
      <header className="library-header">
        <div className="library-header-text">
          {!canJournal && <p role="status">Browser storage is restricted. Permanent deletion is unavailable. Choose Recover projects from this browser to find and back up your documents.</p>}
          <h1 className="library-title">{ui("Projects")}</h1>
          {serverCopies === undefined && (
            <p className="library-subtitle" data-testid="library-local-only">
              {ui("These projects live only in this browser. Export a copy before clearing its data.")}
            </p>
          )}
          {!user && !serverCopies && <OfflinePreparation/>}
        </div>
      </header>
      {recovery && (
        <details
          onToggle={(event) => {
            if (event.currentTarget.open)
              void recovery
                .list()
                .then(setRecoverable)
                .catch(() =>
                  setNotice("Could not read the local project registry."),
                );
          }}
        >
          <summary>{ui("Recover projects from this browser")}</summary>
          <p>
            Choose a project from an earlier local profile to add it to this
            library. Recovered projects stay in this browser until you enable a
            server copy.
          </p>
          {recoverable?.length === 0 && <p>No other local projects found.</p>}
          {recoverable?.map((project) => <div key={project.id}>
            {!canJournal && <button type="button" onClick={()=>void import("../account-device-data.js")
              .then(({exportDeviceProject})=>exportDeviceProject(project))
              .then(bytes=>downloadBytes(bytes,"project-with-history.tar"))
              .catch(()=>setNotice("Could not read all the project files. Restore browser access and retry."))}>Back up {project.name}</button>}
            <button
              type="button"
              disabled={(!canJournal && !!serverCopies) || !!deletionIntent(project.id)}
              onClick={async () => {
                try {
                  await recovery.recover(project);
                  await reload();
                  setRecoverable(await recovery.list());
                } catch {
                  setNotice(
                    "Could not recover the project. Its stored document is still in this browser.",
                  );
                }
              }}
            >
              Recover {project.name}
            </button>
          </div>)}
        </details>
      )}
      <TemplateShelf/>
      <div className="library-controls" data-testid="library-controls">
        <button
          type="button"
          className="library-action library-action-primary"
          data-testid="library-new-project"
          disabled={busy}
          onClick={() => void handleCreate()}
        >
          <span aria-hidden="true">＋</span> {ui("New project")}
        </button>
        <button
          type="button"
          className="library-action"
          data-testid="library-new-from-template"
          onClick={() => setTemplatesOpen(true)}
        >
          {ui("Templates")}
        </button>
        <button
          type="button"
          className="library-action"
          data-testid="library-import-project"
          onClick={() => setImporting(true)}
        >
          <svg
            viewBox="0 0 20 20"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            aria-hidden="true"
          >
            <path d="M5 2h7l3 3v13H5Z M11 2v4h4 M8 9h4 M8 12h4" />
          </svg>{" "}
          {ui("Import project")}
        </button>
        <div className="library-find">
          <label className="library-search-wrap">
            <svg
              viewBox="0 0 20 20"
              width="17"
              height="17"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <circle cx="8.5" cy="8.5" r="5.5" />
              <path d="m13 13 4 4" />
            </svg>
            <input
              ref={searchRef}
              onKeyDown={event => {
                if (event.key === "Escape" && query && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  setQuery("");
                }
              }}
              className="library-search"
              data-testid="library-search"
              type="search"
              value={query}
              placeholder={ui("Search projects")}
              aria-label={ui("Search projects")}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {user && window.__GALLEY_CONFIG__?.managedProvider && (
            <SemanticSearchPanel
              key={user.userId}
              accountId={user.userId}
              view={searchView}
              getProjects={async (signal) => {
                const owned = (await store.listProjectsForUser(userId)).filter(
                  (project) =>
                    project.ownerId === userId &&
                    !project.ownerGroupId &&
                    localEditTime(project.id, "account:" + user.userId) > 0 &&
                    !isSearchDeviceOnly(project.id),
                );
                signal.throwIfAborted();
                const accountLocalOnly = serverCopies
                  ? await listAccountLocalOnlyForSearch(user.userId, signal)
                  : undefined;
                const eligible = owned.filter(
                  (project) =>
                    !accountLocalOnly?.has(project.id) &&
                    !isSearchDeviceOnly(project.id),
                );
                return sortProjects(
                  filterProjects(eligible, {
                    query: "",
                    tag: activeTag,
                    showArchived,
                  }),
                  order,
                );
              }}
            />
          )}
        </div>
      </div>
      <div className="library-secondary-controls">
        <label className="library-order">
          {ui("Sort by")}{" "}
          <select
            value={order}
            onChange={(event) =>
              setOrder(event.target.value === "name" ? "name" : "recent")
            }
          >
            <option value="recent">{ui("Recently edited")}</option>
            <option value="name">{ui("Name (A–Z)")}</option>
          </select>
        </label>
        <details className="library-views"><summary>{ui("Views")}</summary>
        <div className="library-saved-views">
          <label>
            Saved view{" "}
            <select
              aria-label={ui("Saved view")}
              value={pickedView}
              onChange={(event) => {
                setPickedView(event.target.value);
                const view = savedViews.find(
                  (v) => v.name === event.target.value,
                );
                if (view) applyView(view);
              }}
            >
              <option value="">Choose a view</option>
              {savedViews.map((view) => (
                <option key={view.name}>{view.name}</option>
              ))}
            </select>
          </label>
          <input
            aria-label={ui("New view name")}
            value={viewName}
            onChange={(event) => setViewName(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) saveView();
            }}
            placeholder="Name this view"
          />
          {viewName && !viewName.trim() && <small role="status">Use a name with at least one visible character.</small>}
          <button type="button" disabled={!viewName.trim()} onClick={() => saveView()}>
            Save view
          </button>
          {pickedView && <>
            <button type="button" disabled={!viewName.trim() || viewName.trim() === pickedView} onClick={() => saveView(true)}>Rename view</button>
            <button type="button" onClick={() => writeViews(savedViews.filter(v => v.name !== pickedView))}>Remove view</button>
          </>}
          {previousViews && <button type="button" onClick={() => writeViews(previousViews, true)}>Undo view change</button>}
        </div></details>
        <label className="library-archived-toggle">
          <input
            type="checkbox"
            data-testid="show-archived"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />{" "}
          {ui("Show trash")} ({trashCount})
        </label>
      </div>
      {showArchived && !loading && <small>{trashCount
        ? "Trash is shown alongside active projects. Restore a document to return it to Projects."
        : "Trash is empty. Only active projects are shown."}</small>}
      {currentView && <div className="library-filter-feedback">
        <small>
          <bdi>{currentView.name}</bdi>{viewChanged && " (modified)"} · {currentView.query && <>“<bdi>{currentView.query}</bdi>” · </>}
          {currentView.tag && <>#<bdi>{currentView.tag}</bdi> · </>}
          {currentView.showArchived ? "Including trash" : "Active only"} · {ui(currentView.order === "name" ? "Name (A–Z)" : "Recently edited")}
        </small>
        {viewChanged && <button type="button" onClick={() => applyView(currentView)}>Reapply saved view</button>}
      </div>}
      {filtering && <div className="library-filter-feedback">
        {!loading && <small role="status">{visible.length} / {available} {ui("Projects")}</small>}
        {query && <button type="button" onClick={() => { setQuery(""); searchRef.current?.focus(); }}>
          {uiLocale === "it" ? "Azzera ricerca" : "Clear search"}
        </button>}
        {activeTag && <button type="button" onClick={() => { setActiveTag(null); setPickedView(""); }}>× <bdi>{activeTag}</bdi></button>}
        <button type="button" onClick={() => { setQuery(""); setActiveTag(null); setPickedView(""); }}>{ui("Clear filters")}</button>
      </div>}
      {allTags.length > 0 && (
        <div
          className="library-tag-filter"
          data-testid="tag-filter"
          role="group"
          aria-label="Filter by tag"
        >
          {allTags.map((tag) => (
            <button
              key={tag}
              className="library-tag-chip"
              data-testid="tag-filter-chip"
              data-tag={tag}
              data-active={activeTag === tag ? "true" : undefined}
              type="button"
              aria-pressed={activeTag === tag}
              style={{ "--tag-color": tagColor(tag) } as React.CSSProperties}
              onClick={() => setActiveTag(activeTag === tag ? null : tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
      {loading ? (
        <div className="library-loading" data-testid="library-loading">
          {ui("Loading projects…")}
        </div>
      ) : (
        <>
          {notice !== null && (
            <p
              className="library-empty"
              role="alert"
              data-testid="library-notice"
            >
              {notice}
            </p>
          )}
          {elsewhere.length > 0 && (
            <section
              className="library-connected"
              data-testid="library-connected"
              aria-labelledby="library-connected-title"
            >
              <h2
                className="library-connected-title"
                id="library-connected-title"
              >
                On the server
              </h2>
              <p className="library-connected-hint">
                {serverCopies !== undefined
                  ? hostedStorageEnabled()
                    ? "Open a project to restore its text, images and fonts in this browser."
                    : "Projects this server keeps for your account that this browser does not hold. Opening one restores its text here; images and fonts are not in the server copy."
                  : "Projects you connected from another device. They open from their server copy, to read and to review changes."}
              </p>
              <div className="library-grid">
                {elsewhere.map((c) => (
                  <article
                    key={c.projectId}
                    className="library-card"
                    data-testid="connected-project-card"
                    data-project-id={c.projectId}
                  >

                <div className="library-card-body">
                      <div className="library-card-copy">
                        <h3 className="library-card-name">
                          {c.name ?? c.projectId}
                        </h3>
                        <p className="library-card-meta">
                          {restoringId === c.projectId
                            ? "Restoring…"
                            : "Not on this device"}
                        </p>
                      </div>
                    </div>
                    <button
                      className="library-card-open"
                      data-testid="open-connected-project"
                      type="button"
                      aria-label={`Open ${c.name ?? c.projectId}`}
                      disabled={restoringId !== null}
                      onClick={() =>
                        serverCopies !== undefined
                          ? void handleRestore(c)
                          : onOpenConnected?.(c.projectId)
                      }
                    />
                  </article>
                ))}
              </div>
            </section>
          )}
          {projects.length === 0 ? (
            <p className="library-empty" data-testid="library-empty">
              Your next document starts here. Choose a template or create a
              blank project.
            </p>
          ) : visible.length === 0 ? (
            <p className="library-empty" data-testid="library-no-matches">
              {filtering
                ? "No projects match your search."
                : "No active projects."}
              {!showArchived && trashCount > 0 && (
                <button type="button" onClick={() => setShowArchived(true)}>Include trash in results</button>
              )}
            </p>
          ) : null}
          {!bulkBusy && selection.size === 0 && eligible.length > 1 && (
            <div className="library-filter-feedback">
              <button type="button" onClick={() => setSelection(new Set(eligible.map(p => p.id)))}>
                Select all {eligible.length} shown
              </button>
            </div>
          )}
          {(selection.size > 0 || bulkBusy) && <div
            className="library-bulk"
            role="group"
            aria-label="Organize selected projects"
          >
            <button
              type="button"
              disabled={bulkBusy || checked.length === eligible.length}
              onClick={() => { setConfirmBulkArchive(false); setSelection(new Set(eligible.map(p => p.id))); }}
            >
              Select all {eligible.length} shown
            </button>
            <button type="button" disabled={bulkBusy || !eligible.length} onClick={() => {
              setConfirmBulkArchive(false);
              setSelection(new Set(eligible.filter(p => !selection.has(p.id)).map(p => p.id)));
            }}>
              Invert selection
            </button>
            <button
              type="button"
              disabled={bulkBusy || selection.size === 0}
              onClick={() => { setConfirmBulkArchive(false); setSelection(new Set()); }}
            >
              Clear selection
            </button>
            <span role="status">
              {selection.size} selected
              {!!toRestore.length && !!toTrash.length && ` · ${toTrash.length} active, ${toRestore.length} in trash`}
              {!!hiddenCount && !bulkBusy && " · Some projects became unavailable. Select again."}
              {bulkBusy && bulkProgress
                ? ` · ${bulkProgress.completed}/${bulkProgress.total} processed · ${bulkProgress.failures.length} failed`
                : ""}
            </span>
            <input
              aria-label="Tag selected projects"
              placeholder="Tag selected"
              disabled={bulkBusy}
              value={bulkTag}
              onChange={(event) => setBulkTag(event.target.value)}
            />
            {bulkTag && !bulkTag.trim() && <small role="status">A tag cannot contain only spaces.</small>}
            {bulkTag && <button type="button" disabled={bulkBusy} onClick={() => setBulkTag("")}>Clear tag</button>}
            <button
              type="button"
              disabled={bulkBusy || !!hiddenCount || !selection.size || !bulkTag.trim()}
              onClick={() => void runBulk({ kind: "tag", tag: bulkTag })}
            >
              Add tag
            </button>
            <button
              type="button"
              disabled={bulkBusy || !!hiddenCount || !toTrash.length}
              onClick={() => setConfirmBulkArchive(true)}
            >
              Move selected to trash
            </button>
            {toRestore.length > 0 && <button
              type="button"
              disabled={bulkBusy || !!hiddenCount}
              onClick={() => void runBulk({ kind: "archive", archived: false })}
            >
              Restore selected
            </button>}
            {confirmBulkArchive && !hiddenCount && toTrash.length > 0 && (
              <div role="group" aria-label="Confirm selected trash">
                <p>
                  Move {toTrash.length} selected {toTrash.length === 1 ? "project" : "projects"} to recoverable trash:{" "}
                  {toTrash.map((p) => p.name).join(", ")}. Documents and history are kept until permanent
                  deletion.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    void runBulk({ kind: "archive", archived: true })
                  }
                >
                  Confirm move to trash
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBulkArchive(false)}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>}
          <div className="library-grid" data-testid="library-grid">
            {visible.map((project) => (
              <article
                key={project.id}
                className={`library-card${project.archived === true ? " library-card-archived" : ""}`}
                data-testid="project-card"
                data-project-id={project.id}
                data-archived={project.archived === true ? "true" : undefined}
              >
                <label className="library-card-selection">
                  <input
                    type="checkbox"
                    aria-label={`${ui("Select")} ${project.name}`}
                    data-testid="select-project"
                    checked={selection.has(project.id)}
                    disabled={bulkBusy || pendingIds.has(project.id)}
                    onChange={(event) => {
                      setConfirmBulkArchive(false);
                      const checked = event.target.checked;
                      setSelection((previous) => {
                        const next = new Set(previous);
                        if (checked) next.add(project.id);
                        else next.delete(project.id);
                        return next;
                      });
                    }}
                  />{" "}
                  {ui("Select")}
                </label>

                {!project.archived && <ReviewCue id={project.id} open={() => onOpen(project.id)} />}
                <div className="library-card-body">
                  {scope && <ProjectThumbnail id={project.id} scope={scope} />}
                  <div className="library-card-copy">
                    {renamingId === project.id ? (
                      <input
                        className="library-card-name-input"
                        data-testid="rename-project-input"
                        type="text"
                        autoFocus
                        value={renameValue}
                        aria-label={`${ui("Rename")} ${project.name}`}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onBlur={() => void commitRename(project)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commitRename(project);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelRename();
                          }
                        }}
                      />
                    ) : (
                      <h2 className="library-card-name"><bdi>{project.name}</bdi></h2>
                    )}
                    <p className="library-card-meta">
                      {sampleId === project.id && <strong className="library-sample">{ui("Sample")} · {ui("Open example")} · </strong>}
                      {project.updatedAt !== undefined &&
                      Number.isFinite(new Date(project.updatedAt).getTime()) ? (
                        <time
                          dateTime={new Date(project.updatedAt).toISOString()}
                          title={new Date(project.updatedAt).toLocaleString(uiLocale)}
                        >
                          {formatProjectUpdatedLabel(project.updatedAt)}
                        </time>
                      ) : (
                        "Typst project"
                      )}
                      {project.archived === true ? " · In trash" : ""}
                      {serverCopies?.copies != null && (
                        <span
                          data-testid="server-copy-state"
                          data-state={
                            serverCopies.states.get(project.id) ?? "local"
                          }
                        >
                          {" · "}
                          {
                            SERVER_COPY_LABELS[
                              serverCopies.states.get(project.id) ?? "local"
                            ]
                          }
                        </span>
                      )}
                    </p>
                    {(project.tags ?? []).length > 0 && (
                      <div
                        className="library-card-tags"
                        data-testid="project-tags"
                      >
                        {project.tags!.map((tag) => (
                          <span
                            key={tag}
                            className="library-card-tag"
                            data-testid="project-tag"
                            data-tag={tag}
                            style={
                              {
                                "--tag-color": tagColor(tag),
                              } as React.CSSProperties
                            }
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                {!deletionIntent(project.id) && renamingId !== project.id && confirmingLocal !== project.id &&
                  confirmingDeleteId !== project.id && (
                    <button
                      className="library-card-open"
                      data-testid="open-project"
                      type="button"
                      aria-label={`${ui(sampleId === project.id ? "Open example" : "Open")} ${project.name}`}
                      onClick={() => onOpen(project.id)}
                    />
                  )}
                <div
                  className="library-card-menu-wrap"
                  ref={menuProjectId === project.id ? menuRef : undefined}
                >
                  <button
                    type="button"
                    className="library-card-menu-trigger"
                    data-testid="project-menu"
                    disabled={confirmingDeleteId === project.id || confirmingLocal === project.id}
                    aria-label={`${ui("Actions for")} ${project.name}`}
                    aria-expanded={menuProjectId === project.id}
                    aria-controls={`project-actions-${project.id}`}
                    onClick={() =>
                      setMenuProjectId(
                        menuProjectId === project.id ? null : project.id,
                      )
                    }
                  >
                    ⋮
                  </button>
                  {menuProjectId === project.id && (
                    <div
                      className="library-card-menu"
                      id={`project-actions-${project.id}`}
                      role="group"
                      aria-label={`${ui("Actions for")} ${project.name}`}
                    >
                      <button
                        type="button"
                        data-testid="rename-project"
                        onClick={() => {
                          setMenuProjectId(null);
                          beginRename(project);
                        }}
                      >
                        Rename
                      </button>
                      {project.archived && !deletionIntent(project.id) && <button
                        type="button" data-testid="archive-project"
                        aria-label={`Restore ${project.name}`}
                        onClick={() => { setMenuProjectId(null); void handleSetArchived(project.id, false); }}
                      >Restore</button>}
                      {serverCopies !== undefined && !deletionIntent(project.id) &&
                        serverCopies.copies?.find(
                          (c) => c.projectId === project.id,
                        )?.kind !== "connector" && (
                          <button
                            type="button"
                            data-testid="toggle-server-copy"
                            onClick={() => {
                              setMenuProjectId(null);
                              if (serverCopies.isLocalOnly(project.id)) void handleSetLocalOnly(project,false);
                              else setConfirmingLocal(project.id);
                            }}
                          >
                            {serverCopies.isLocalOnly(project.id)
                              ? "Keep a copy on this server"
                              : "Keep only in this browser"}
                          </button>
                        )}
                      <details className="library-tag-editor">
                        <summary data-testid="edit-tags">Edit tags</summary>
                        {(project.tags ?? []).map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            data-testid="remove-tag"
                            aria-label={`Remove tag ${tag} from ${project.name}`}
                            onClick={() => void handleRemoveTag(project, tag)}
                          >
                            {tag} <span aria-hidden="true">×</span>
                          </button>
                        ))}
                        <AddTagForm project={project} onAdd={handleAddTag} />
                      </details>
                      <button
                        type="button"
                        className="library-card-delete"
                        data-testid="delete-project"
                        aria-label={`${project.archived ? "Delete permanently" : "Move to trash"} ${project.name}`}
                        onClick={() => {
                          setMenuProjectId(null);
                          setDeleteServerToo(deletionIntent(project.id)?.remote ?? false);
                          setUnverified(false);
                          setAcceptLoss(false);
                          setConfirmingDeleteId(project.id);
                        }}
                      >
                        {project.archived
                          ? "Delete permanently"
                          : "Move to trash"}
                      </button>
                    </div>
                  )}
                </div>
                {confirmingLocal === project.id && !deletionIntent(project.id) && (
                  <div className="library-card-confirm" role="group" aria-label="Remove the server copy" onKeyDown={e=>{if(e.key==="Escape") setConfirmingLocal(null);}}>
                    <span>Finish editing on other devices and back up first. This removes the server copy after checking this browser. Changes on another device during the switch may be lost.</span>
                    <button className="library-card-delete-cancel" autoFocus type="button" onClick={()=>setConfirmingLocal(null)}>Cancel</button>
                    <button className="library-card-delete-confirm" type="button" data-testid="confirm-keep-local" onClick={()=>{
                      setConfirmingLocal(null);
                      void handleSetLocalOnly(project,true);
                    }}>Verify and remove server copy</button>
                  </div>
                )}
                {confirmingDeleteId === project.id && (
                  <div
                    className="library-card-confirm"
                    data-testid="delete-confirm"
                    role="group"
                    aria-label={`${project.archived ? "Delete permanently" : "Move to trash"} ${project.name}?`}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        cancelDelete();
                      }
                    }}
                  >
                    <span className="library-card-confirm-text">
                      {project.archived
                        ? `Permanently remove “${project.name}”, including this browser’s document, assets and saved history? This cannot be undone.`
                        : `Move “${project.name}” to recoverable trash? Its document and history will be kept.`}
                    </span>
                    {project.archived && (serverCopies || beforeDelete) && (
                      <label>
                        <input
                          type="checkbox"
                          checked={deleteServerToo}
                          disabled={!!deletionIntent(project.id) || deletingId !== null}
                          onChange={(event) =>
                            setDeleteServerToo(event.target.checked)
                          }
                        />
                        Also revoke sharing and delete the server copy if present. Leave unchecked to remove this browser’s copy only.
                      </label>
                    )}
                    {project.archived && !deletionIntent(project.id) && <>
                      <button type="button" onClick={()=>void import("../account-device-data.js")
                        .then(({exportDeviceProject})=>exportDeviceProject(project))
                        .then(bytes=>downloadBytes(bytes,"project-with-history.tar"))
                        .catch(()=>setNotice("Could not prepare a complete backup. Open the document to check missing files."))}>Back up files and device-only history</button>
                      {unverified && !deleteServerToo && <label><input type="checkbox" checked={acceptLoss} onChange={event=>setAcceptLoss(event.target.checked)}/>This may be the only copy. Permanently delete it anyway.</label>}
                    </>}
                    {(deletionPending.includes(project.id) || deletionIntent(project.id)) && (
                      <p role="status">
                        Local cleanup is pending. Close other tabs with this
                        project and retry permanent deletion.
                      </p>
                    )}
                    <div className="library-card-confirm-buttons">
                      <button
                        className="library-card-delete-confirm"
                        data-testid="delete-project-confirm"
                        type="button"
                        disabled={deletingId !== null || (!!project.archived && !canJournal)}
                        aria-label={`${project.archived ? "Delete permanently" : "Move to trash"} ${project.name}`}
                        onClick={() => void handleDelete(project.id)}
                      >
                        {deletingId === project.id
                          ? (project.archived ? "Deleting…" : "Moving to trash…")
                          : project.archived
                            ? "Delete permanently"
                            : "Move to trash"}
                      </button>
                      <button
                        className="library-card-delete-cancel"
                        data-testid="delete-project-cancel"
                        type="button"
                        autoFocus
                        aria-label="Cancel"
                        onClick={cancelDelete}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        </>
      )}
      <ProjectImportPanel
        open={importing}
        onClose={() => setImporting(false)}
      />
      <TemplatePicker
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onPick={handleTemplatePick}
      />
    </section>
  );
}

/**
 * A tiny per-card form to add a tag (own input state so it doesn't re-render the
 * whole grid on each keystroke). Presentational; covered by the library e2e.
 */
function AddTagForm({
  project,
  onAdd,
}: {
  project: Project;
  onAdd: (project: Project, raw: string) => void | Promise<void>;
}) {
  const [value, setValue] = useState("");
  return (
    <form
      className="library-card-addtag"
      data-testid="add-tag-form"
      onSubmit={(e) => {
        e.preventDefault();
        void Promise.resolve(onAdd(project, value)).then(() => setValue(""));
      }}
    >
      <input
        className="library-card-addtag-input"
        data-testid="add-tag-input"
        type="text"
        value={value}
        placeholder="+ tag"
        aria-label={`Add a tag to ${project.name}`}
        onChange={(e) => setValue(e.target.value)}
      />
    </form>
  );
}

function ReviewCue({id, open}: {id: string; open: () => void}) {
  const [saved] = useState(() => reading(id).tasks);
  return saved && saved.open > 0 ? <button type="button" onClick={() => {requestReviews(id); open();}}>
    {saved.open} open comments at last visit · Check
  </button> : null;
}
