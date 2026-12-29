import { useResponsive } from "../use-responsive.js";
import {
  lazy,
  Suspense,
  Fragment,
  useLayoutEffect,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  deskKey,
  forgetProject,
  readDesk,
  defaultDesk,
  readCriteria,
  standard,
  assignCollection,
  isShared,
  belongs,
  rangeSelection,
  matchRemote,
  type Desk,
  type Criteria,
} from "../library-desk.js";
import { canGoBackInApp, navigate, routeHref } from "../router.js";
import { withBase } from "../base.js";
import { LibraryNavigation, LibraryPalette } from "./LibraryNavigation.js";
import {
  DeskIcon,
  DeskDialog,
  RemoteCard,
  LibraryFilters,
  FilterChip,
  OWNERSHIP_LABELS,
  STORAGE_LABELS,
  pastDays,
} from "./DeskTools.js";
import type { ProjectAction } from "./LibraryProjectAction.js";
import { reading, requestReviews } from "../portable-receipt.js";
import {
  ui,
  uiFill,
  statusCount,
  uiLocale,
  projectCollator,
  projectSearchKey,
} from "../ui-locale.js";
import { initialSampleId } from "../durable-seed.js";
import {
  applyLibraryBulkAction,
  readLibraryViews,
  type BulkProgress,
  type LibrarySavedView,
} from "../library-bulk.js";
import {
  deletionIntent,
  pendingProjectDeletions,
  journalAvailable,
  recordDeletion,
  finishDeletion,
  finishRemoteDeletion,
  type DeletionIntent,
} from "../project-deletion.js";
import { downloadBytes, fileStem } from "../download.js";
import { OfflinePreparation } from "./OfflinePreparation.js";
import type { Project, ProjectId, ProjectStore, UserId } from "@galley/shared";
import { ProjectImportPanel } from "./ProjectImportPanel.js";
import { TemplatePicker } from "./TemplatePicker.js";
import { EINSTEIN_TEMPLATE_ID, BLANK_TEMPLATE_ID } from "../templates/index.js";
import {
  createProject,
  einsteinSeed,
  blankSeed,
  uniqueName,
} from "../project-create.js";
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
import { matchesKeys } from "../use-shortcuts.js";
import {
  isSearchDeviceOnly,
  listAccountLocalOnlyForSearch,
  rememberSearchDeviceOnly,
} from "../server-copy.js";
import { SemanticSearchPanel } from "./SemanticSearchPanel.js";
import "./library.css";
import "./library-desk.css";

const LibraryAssistant = lazy(() =>
  import("./LibraryAssistant.js").then((m) => ({
    default: m.LibraryAssistant,
  })),
);
const LibraryProjectAction = lazy(() =>
  import("./LibraryProjectAction.js").then((m) => ({
    default: m.LibraryProjectAction,
  })),
);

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
  verifyRetainedServer?: (project: Project) => Promise<boolean>;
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

/** One message at a time. A new one also replaces what the last could undo. */
interface LibraryNotice {
  text: string;
  /** Interrupts a screen reader; everything else is announced politely. */
  failed?: boolean;
  /** Projects this notice reports as moved to trash, for its Undo button. */
  undo?: string[];
}

const failure = (text: string): LibraryNotice => ({ text: ui(text), failed: true });

/** Thrown and returned messages are translated where the app knows them. */
const failureOf = (error: unknown, fallback: string) =>
  failure(error instanceof Error ? error.message : fallback);

const addedTo = (name: string, count: number): LibraryNotice => ({
  text: uiFill(
    count === 1 ? "Added to {name}." : "Added {n} projects to {name}.",
    { n: count, name },
  ),
});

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
  return edited(
    new Date(timestamp).toLocaleDateString(uiLocale, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }),
  );
}

/** A sentence's list of projects: at most five, then how many more there are. */
export function shortList(items: readonly string[]): string {
  const rest = items.length - 5;
  return (
    items.slice(0, 5).join(", ") +
    (rest > 0 ? " " + ui("and {n} more").replace("{n}", String(rest)) : "")
  );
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
  const cover = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let disposed = false;
    let url: string | undefined;
    // Read the image only once its card comes near the screen.
    const near = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      near.disconnect();
      void loadLibraryThumbnail(id, scope)
        .then((png) => {
          if (!disposed && png) {
            url = URL.createObjectURL(png);
            setSrc(url);
          }
        })
        .catch(() => {});
    }, { rootMargin: "400px" });
    if (cover.current) near.observe(cover.current);
    return () => {
      disposed = true;
      near.disconnect();
      setSrc(undefined);
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, scope]);
  return src ? (
    <img className="library-thumbnail" src={src} alt="" decoding="async" />
  ) : (
    <span className="desk-cover" ref={cover}>
      <DeskIcon icon="page" />
    </span>
  );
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
  const [notice, setNotice] = useState<LibraryNotice | null>(null);
  const [recoverable, setRecoverable] = useState<Project[] | null>(null);
  // Shown in the recovery section itself: a notice stays behind the open dialog.
  const [recoveryStatus, setRecoveryStatus] = useState<{
    text: string;
    failed?: boolean;
  } | null>(null);
  const [backingUp, setBackingUp] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [changingStorage, setChangingStorage] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const createInProgress = useRef(false);
  const key = deskKey(scope);
  const [desk, setDesk] = useState<Desk>(() => {
    try {
      return readDesk(localStorage.getItem(key));
    } catch {
      return defaultDesk;
    }
  });
  const [previous] = useState(() => {
    try {
      return readLibraryViews(sessionStorage.getItem(key + ".filters"))[0];
    } catch {
      return undefined;
    }
  });
  const [criteria, setCriteria] = useState<Criteria>(() =>
    readCriteria(previous?.criteria ?? standard),
  );
  useEffect(() => {
    if (
      criteria.section.startsWith("collection:") &&
      !desk.collections.some((c) => "collection:" + c.name === criteria.section)
    )
      setCriteria({ ...criteria, section: "all" });
  }, [criteria, desk.collections]);
  const { section } = criteria;
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [storage, setStorage] = useState<Project | true | null>(null);
  const [assistant, setAssistant] = useState<Project | null | undefined>();
  const [operation, setOperation] = useState<{
    project: Project;
    action: ProjectAction;
  }>();
  const [collect, setCollect] = useState<Project[] | null>(null);
  const [duplicatePicker, setDuplicatePicker] = useState(false);
  const [collectionName, setCollectionName] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [moreTags, setMoreTags] = useState(false);
  const anchor = useRef<string | null>(null);
  const creationRef = useRef<HTMLDetailsElement>(null);
  const { narrow: compact } = useResponsive(700);
  const viewsRef = useRef<HTMLDetailsElement>(null);
  const filterRef = useRef<HTMLDetailsElement>(null);
  const [filingError, setFilingError] = useState(false);
  const titleClick = useRef<number>();
  const longPress = useRef<number>();
  const touched = useRef(false);
  const [order, setOrder] = useState<ProjectOrder>(previous?.order ?? "recent");
  const [importing, setImporting] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(previous?.query ?? "");
  const [activeTag, setActiveTag] = useState<string | null>(
    previous?.tag ?? null,
  );
  const [showArchived, setShowArchived] = useState(
    previous?.showArchived ?? false,
  );
  useEffect(() => {
    try {
      sessionStorage.setItem(
        key + ".filters",
        JSON.stringify([
          {
            name: "session",
            query,
            tag: activeTag,
            showArchived,
            order,
            criteria,
          },
        ]),
      );
    } catch {
      /* Still usable with session storage disabled. */
    }
  }, [key, query, activeTag, showArchived, order, criteria]);
  function updateDesk(change: Partial<Desk>) {
    const next = { ...desk, ...change };
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      if (change.collections) {
        setNotice(
          failure(
            "Could not save this collection. Check browser storage and try again.",
          ),
        );
        return false;
      }
      setNotice(
        failure(
          "These library preferences will last only until you leave Projects.",
        ),
      );
    }
    setDesk(next);
    return true;
  }
  function togglePin(id: string) {
    updateDesk({
      pins: desk.pins.includes(id)
        ? desk.pins.filter((item) => item !== id)
        : [...desk.pins, id],
    });
  }
  function clearFilters(next = section) {
    setCriteria({ ...standard, section: next });
    setQuery("");
    setActiveTag(null);
    setShowArchived(false);
    setPickedView("");
    setSelectMode(false);
    setMoreTags(false);
  }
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
  const [previousViews, setPreviousViews] = useState<LibrarySavedView[] | null>(
    null,
  );
  // Another tab changed what this one would otherwise write over.
  useEffect(() => {
    function refresh(e: StorageEvent) {
      if (e.key === key || e.key === null) setDesk(readDesk(e.newValue));
      if (e.key === viewsKey || e.key === null) {
        setSavedViews(readLibraryViews(e.newValue));
        setPreviousViews(null);
      }
    }
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [key, viewsKey]);
  const [viewName, setViewName] = useState("");
  useEffect(() => {
    setSelection(new Set());
    setConfirmBulkArchive(false);
    anchor.current = null;
  }, [query, activeTag, showArchived, criteria]);

  // Template picker — opens the TemplatePicker overlay; on pick, creates a new
  // project from the chosen template and navigates to it (never replaces anything;
  // there is no "current project" on the Projects page).
  const [sampleId] = useState(() => initialSampleId());
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [menuProjectId, setMenuProjectId] = useState<ProjectId | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const trigger = menuRef.current;
    const menu = popupRef.current;
    if (!trigger || !menu) return;
    const position = () => {
      if (window.innerWidth <= 699) {
        menu.style.removeProperty("top");
        menu.style.removeProperty("right");
        return;
      }
      const rect = trigger.getBoundingClientRect();
      menu.style.right = Math.max(12, window.innerWidth - rect.right) + "px";
      menu.style.top =
        Math.max(
          12,
          Math.min(
            rect.bottom + 4,
            window.innerHeight - menu.offsetHeight - 12,
          ),
        ) + "px";
    };
    position();
    menu
      .querySelector<HTMLElement>("a,button[data-testid]")
      ?.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    };
  }, [menuProjectId]);
  useEffect(() => {
    if (menuProjectId === null) return;
    const closeOutside = (event: MouseEvent) => {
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
    document.addEventListener("click", closeOutside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", closeOutside);
      document.removeEventListener("keydown", escape);
    };
  }, [menuProjectId]);

  /** A new project must be told apart from those the library already lists. */
  const freeName = useCallback(
    async (base: string) =>
      uniqueName(
        base,
        (await store.listProjectsForUser(userId)).map((p) => p.name),
      ),
    [store, userId],
  );

  const handleTemplatePick = useCallback(
    async (template: ProjectTemplate) => {
      if (template.id === EINSTEIN_TEMPLATE_ID) {
        // Einstein: creates a NEW project with the 1905 demo history, then navigates.
        await createProject(einsteinSeed(), { store, ownerId: userId });
        return;
      }
      if (template.id === BLANK_TEMPLATE_ID) {
        // Blank "Empty project": the catalog card carries no files (its main has
        // nothing to point at), so seed the canonical blank starter (a single
        // `/main.typ`) instead — otherwise the new project's main would dangle
        // and the editor would never settle.
        await createProject(blankSeed(), { store, ownerId: userId });
        return;
      }
      const seed = {
        kind: "blank" as const,
        files: template.files,
        mainPath: template.main,
        demoHistory: false,
        name: await freeName(template.name),
      };
      if (template.id === JOURNAL_DEMO_ID) {
        // An unavailable face can fall back to the built-in serif and leave the
        // manuscript usable. The regular template path never fetches demo assets.
        const fonts = await loadJournalDemoFonts().catch(() => []);
        await createProjectWithBinaries(seed, fonts);
      } else {
        await createProject(seed, { store, ownerId: userId });
      }
    },
    [store, userId, freeName],
  );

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
    setLoadFailed(false);
  }, [store, userId, scope]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void store
      .listProjectsForUser(userId)
      .then((list) => {
        if (!alive) return;
        setProjects(withLocalEdits(list, scope));
        setLoadFailed(false);
      })
      .catch(() => {
        if (!alive) return;
        setLoadFailed(true);
        setNotice(
          failure(
            "Could not open the project library. Close other Accapo tabs and try again. Your existing projects have not been deleted.",
          ),
        );
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [store, userId, scope, loadAttempt]);

  // Keyboard focus after the control that had it left the page: back to the same
  // card's menu, to the card now in its place, or to the search field.
  const [focusRequest, setFocusRequest] = useState<{
    id: string;
    index: number;
  } | null>(null);
  const projectCards = () => [
    ...document.querySelectorAll<HTMLElement>("[data-testid='project-card']"),
  ];
  const cardIndex = (id: string) =>
    projectCards().findIndex((card) => card.dataset.projectId === id);
  const focusCard = (id: string, index = cardIndex(id)) =>
    setFocusRequest({ id, index });
  useEffect(() => {
    // The person has moved on when something else already holds the focus.
    if (!focusRequest || document.activeElement !== document.body) return;
    const cards = projectCards();
    const card =
      cards.find((item) => item.dataset.projectId === focusRequest.id) ??
      cards[Math.min(focusRequest.index, cards.length - 1)];
    (
      card?.querySelector<HTMLElement>("[data-testid='project-menu']") ??
      searchRef.current
    )?.focus();
  }, [focusRequest]);

  const handleCreate = async () => {
    if (createInProgress.current) return;
    createInProgress.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const seed = blankSeed(await freeName(ui("Untitled project")));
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
        failure(
          "Could not create the project. Check this browser’s available storage and try again.",
        ),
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
  const [confirmingLocal, setConfirmingLocal] = useState<string | null>(null);
  const [acceptLoss, setAcceptLoss] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] =
    useState<ProjectId | null>(null);

  const handleDelete = useCallback(
    async (id: ProjectId) => {
      if (deletingId !== null) return;
      setNotice(null);
      setDeletingId(id);
      const index = cardIndex(id);
      try {
        const project = projects.find((p) => p.id === id);
        if (project?.archived !== true) {
          await store.updateProject(id, {
            archived: true,
            updatedAt: Date.now(),
          });
          setNotice({ text: ui("Moved to trash."), undo: [id] });
        } else {
          await store.updateProject(id, {});
          const pending = deletionIntent(id);
          const remote = pending?.remote ?? deleteServerToo;
          let verified = false;
          if (!pending && !remote && serverCopies && !acceptLoss) {
            verified = !!(await serverCopies.verifyRetainedServer?.(project));
            if (!verified) {
              setUnverified(true);
              setNotice(
                failure(
                  "No complete server copy was verified. Back up this project first or explicitly confirm permanent loss.",
                ),
              );
              return;
            }
          }
          const intent: DeletionIntent = pending ?? {
            remote,
            phase: "confirmed",
            ...(remote
              ? {
                  targets: {
                    sharing: !!beforeDelete,
                    replica: !!serverCopies,
                    ...(user ? { account: user.userId } : {}),
                  },
                }
              : {}),
          };
          if (!pending) recordDeletion(id, intent);
          await finishRemoteDeletion(
            intent,
            id,
            user?.userId,
            beforeDelete,
            serverCopies?.erase,
          );
          serverCopies?.cancelUpload?.(id);
          if (pending?.phase !== "registry") {
            recordDeletion(id, { ...intent, phase: "local" });
            await onDeleted?.(id);
            recordDeletion(id, { ...intent, phase: "registry" });
          }
          await store.deleteProject(id);
          rememberSearchDeviceOnly(id, false);
          finishDeletion(id);
          try {
            const saved = readDesk(localStorage.getItem(key));
            localStorage.setItem(key, JSON.stringify(forgetProject(saved, id)));
          } catch {
            /* Library preferences are optional. */
          }
          setDesk((current) => forgetProject(current, id));
          setNotice({
            text: ui(
              remote
                ? "Project permanently deleted from this browser and its server copy, where enabled."
                : verified
                  ? "Local project removed. The server confirmed the retained copy."
                  : "Local project permanently deleted. No server copy was verified.",
            ),
          });
        }
        setConfirmingDeleteId(null);
        await reload();
        focusCard(id, index);
      } catch (error) {
        setNotice(
          failureOf(
            error,
            "Deletion did not finish. Retry to complete cleanup.",
          ),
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
      key,
    ],
  );

  const runBulk = async (
    action: Parameters<typeof applyLibraryBulkAction>[2],
  ) => {
    const targets =
      action.kind === "tag" ? checked : action.archived ? toTrash : toRestore;
    if (bulkBusy || hiddenCount || !targets.length) return;
    setBulkBusy(true);
    setBulkProgress(null);
    setNotice(null);
    setConfirmBulkArchive(false);
    try {
      const result = await applyLibraryBulkAction(
        store,
        targets
          .map((project) => project.id)
          .filter((id) => !deletionIntent(id)),
        action,
        setBulkProgress,
      );
      const updated = result.completed - result.failures.length;
      const summary = uiFill("{n} of {total} selected projects updated.", {
        n: updated,
        total: result.total,
      });
      const failed = result.failures.map((f) => {
        const name = targets.find((project) => project.id === f.id)!.name;
        return `${name}: ${f.error.replaceAll(f.id, name)}`;
      });
      const failures = failed.length
        ? " " +
          uiFill("{n} failed: {list}", {
            n: failed.length,
            list: shortList(failed),
          })
        : "";
      // Publish completion only when the refreshed cards and their final
      // selection are ready. Keep failed items selected for a retry.
      let refreshWarning = "";
      try {
        await reload();
      } catch {
        refreshWarning = " " + ui("Reload to refresh this project list.");
      }
      setSelection(new Set(result.failures.map((f) => f.id)));
      setNotice({
        text: summary + failures + refreshWarning,
        failed: failures !== "" || refreshWarning !== "",
        undo:
          action.kind === "archive" && action.archived
            ? targets
                .filter((p) => !result.failures.some((f) => f.id === p.id))
                .map((p) => p.id)
            : [],
      });
      setSelectMode(false);
    } finally {
      setBulkBusy(false);
    }
  };
  const [pickedView, setPickedView] = useState("");
  const writeViews = (next: LibrarySavedView[], undo = false) => {
    try {
      localStorage.setItem(viewsKey, JSON.stringify(next));
      setPreviousViews(undo ? null : savedViews);
      setSavedViews(next);
      setPickedView("");
      setViewName("");
    } catch {
      setNotice(failure("This browser could not save the view."));
    }
  };
  const currentView = savedViews.find((view) => view.name === pickedView);
  const viewChanged =
    currentView &&
    (JSON.stringify(readCriteria(currentView.criteria ?? standard)) !==
      JSON.stringify(criteria) ||
      currentView.query !== query ||
      currentView.tag !== activeTag ||
      currentView.showArchived !== showArchived ||
      currentView.order !== order);
  const applyView = (view: LibrarySavedView) => {
    setCriteria(readCriteria(view.criteria ?? standard));
    setQuery(view.query);
    setActiveTag(view.tag);
    setShowArchived(view.showArchived);
    setOrder(view.order);
  };
  const saveView = (rename = false) => {
    const name = viewName.trim();
    const previous =
      rename && savedViews.find((view) => view.name === pickedView);
    if (!name || (rename && !previous)) return;
    if (
      savedViews.some((view) => view.name === name) &&
      !window.confirm(uiFill("Replace saved view “{name}”?", { name }))
    )
      return;
    writeViews([
      ...savedViews.filter(
        (v) => v.name !== name && (!rename || v.name !== pickedView),
      ),
      previous
        ? { ...previous, name }
        : { name, query, tag: activeTag, showArchived, order, criteria },
    ]);
  };

  const handleRestore = async (copy: { projectId: string; name?: string }) => {
    if (serverCopies === undefined || restoringId !== null) return;
    setNotice(null);
    setRestoringId(copy.projectId);
    const result = await serverCopies
      .restore(copy)
      .catch(() => ({
        status: "failed" as const,
        error: "Restore stopped. Check local storage and try again.",
      }))
      .finally(() => setRestoringId(null));
    if (result.status === "failed") setNotice(failure(result.error));
    else if (result.status === "incomplete") {
      await reload();
      setNotice(
        failure(
          "Text restored. Some images or fonts are missing. Open the project to retry.",
        ),
      );
    } else onOpen(copy.projectId);
  };

  const handleSetLocalOnly = async (project: Project, localOnly: boolean) => {
    if (serverCopies === undefined || changingStorage) return;
    setChangingStorage(true);
    // The check reads the server, the document and every asset.
    setNotice({
      text: ui(
        localOnly
          ? "Checking the copy on this device…"
          : "Copying the project to this server…",
      ),
    });
    try {
      const problem = await serverCopies.setLocalOnly(project, localOnly);
      setNotice(
        problem !== null
          ? failure(problem)
          : {
              text: uiFill(
                localOnly
                  ? "“{name}” is now kept only in this browser."
                  : "“{name}” is no longer kept only in this browser.",
                { name: project.name },
              ),
            },
      );
    } catch {
      setNotice(
        failure("Could not verify the retained copy. Check storage and retry."),
      );
    } finally {
      setChangingStorage(false);
    }
  };

  // Projects the server holds and this browser does not. With server copies
  // they are restored here; a connector-only deployment opens them as a guest.
  const allRemote =
    serverCopies !== undefined
      ? connectedElsewhere(serverCopies.copies ?? [], projects)
      : onOpenConnected !== undefined
        ? connectedElsewhere(connected, projects)
        : [];

  const cancelDelete = useCallback(() => {
    setConfirmingDeleteId(null);
    if (confirmingDeleteId !== null) focusCard(confirmingDeleteId);
  }, [confirmingDeleteId]);

  const backUp = async (project: Project, failed: () => void) => {
    if (backingUp !== null) return;
    setBackingUp(project.id);
    try {
      const { exportDeviceProject } = await import("../account-device-data.js");
      downloadBytes(
        await exportDeviceProject(project),
        fileStem(project.name, "project") + "-with-history.tar",
      );
    } catch {
      failed();
    } finally {
      setBackingUp(null);
    }
  };

  /** Resolves to false, with a notice, when nothing was saved. */
  const saveMetadata = useCallback(
    async (id: ProjectId, patch: Parameters<typeof store.updateProject>[1]) => {
      try {
        await store.updateProject(id, patch);
      } catch (error) {
        setNotice(
          failure(
            error instanceof Error && error.message.includes("newer")
              ? "This project needs a newer version of Accapo. Its record was left unchanged."
              : "Could not update this project. Check local storage and try again.",
          ),
        );
        return false;
      }
      try {
        await reload();
      } catch {
        setNotice(
          failure("The update was saved. Reload to refresh this project list."),
        );
      }
      return true;
    },
    [store, reload],
  );

  const handleSetArchived = useCallback(
    async (id: ProjectId, archived: boolean) => {
      const index = cardIndex(id);
      if (!(await saveMetadata(id, { archived, updatedAt: Date.now() }))) return;
      if (!archived) setNotice({ text: ui("Restored from trash.") });
      focusCard(id, index);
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

  const cancelRename = useCallback((id: ProjectId) => {
    renameCancelledRef.current = true;
    setRenamingId(null);
    setRenameValue("");
    focusCard(id);
  }, []);

  const commitRename = useCallback(
    async (project: Project, byKey = false) => {
      // A cancel (Escape) unmounts the input and fires its blur — skip the write.
      if (renameCancelledRef.current) {
        renameCancelledRef.current = false;
        return;
      }
      const clean = normalizeProjectName(renameValue);
      const index = cardIndex(project.id);
      setRenamingId(null);
      setRenameValue("");
      if (byKey) focusCard(project.id, index);
      if (clean === null || clean === project.name) return;
      const saved = await saveMetadata(project.id, {
        name: clean,
        updatedAt: Date.now(),
      });
      if (!saved) {
        // Reopen with the typed name, unless another card is being renamed.
        renameCancelledRef.current = false;
        setRenamingId((current) => current ?? project.id);
        setRenameValue((current) => current || clean);
      } else if (byKey) focusCard(project.id, index);
    },
    [renameValue, saveMetadata],
  );

  const handleAddTag = useCallback(
    async (project: Project, raw: string) => {
      const tag = normalizeProjectName(raw);
      if (tag === null) return true;
      const tags = project.tags ?? [];
      if (tags.includes(tag)) return true;
      return saveMetadata(project.id, {
        tagAction: { kind: "add", tag },
        updatedAt: Date.now(),
      });
    },
    [saveMetadata],
  );

  const handleRemoveTag = useCallback(
    async (project: Project, tag: string) => {
      await saveMetadata(project.id, {
        tagAction: { kind: "remove", tag },
        updatedAt: Date.now(),
      });
    },
    [saveMetadata],
  );

  // Another tab may have created, renamed or trashed projects meanwhile.
  const settled =
    !loading &&
    !bulkBusy &&
    renamingId === null &&
    confirmingDeleteId === null &&
    deletingId === null;
  useEffect(() => {
    if (!settled) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void reload().catch(() => {});
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [settled, reload]);

  const inTrash = section === "trash";
  const active = projects.filter((p) => !p.archived);
  const allTags = useMemo(() => collectTags(projects), [projects]);
  const pendingIds = new Set([
    ...pendingProjectDeletions(),
    ...deletionPending,
  ]);
  const visible = useMemo(() => {
    const now = Date.now();
    const rows = filterProjects(projects, {
      query,
      tag: activeTag,
      showArchived: showArchived || inTrash,
    }).filter((p) =>
      belongs(
        p,
        criteria,
        desk,
        userId,
        serverCopies?.states.get(p.id) ?? "local",
        now,
      ),
    );
    if (section === "recent" && order === "recent")
      return rows.sort(
        (a, b) => desk.opened.indexOf(a.id) - desk.opened.indexOf(b.id),
      );
    const list = sortProjects(rows, order);
    return section === "all" && order === "recent"
      ? list.sort(
          (a, b) =>
            Number(desk.pins.includes(b.id)) - Number(desk.pins.includes(a.id)),
        )
      : list;
  }, [
    projects,
    query,
    activeTag,
    showArchived,
    inTrash,
    section,
    criteria,
    desk,
    userId,
    serverCopies?.states,
    order,
  ]);
  const elsewhere = allRemote.filter((p) =>
    matchRemote(p.name ?? p.projectId, criteria, query, activeTag),
  );
  // Server-only entries have no local edit clock. Keep them after dated rows,
  // but sort titles across both sources when the reader chooses Name.
  const entries = [
    ...visible.map((project) => ({ name: project.name, project })),
    ...elsewhere.map((remote) => ({
      name: remote.name ?? remote.projectId,
      remote,
    })),
  ];
  if (order === "name")
    entries.sort((a, b) => projectCollator.compare(a.name, b.name));
  const trashCount = projects.length - active.length;
  const available = inTrash
    ? trashCount
    : projects.length - (showArchived ? 0 : trashCount) + allRemote.length;
  const total = visible.length + elsewhere.length;
  const hasPins =
    section === "all" &&
    order === "recent" &&
    visible.some((p) => desk.pins.includes(p.id));
  // Below the headings of the two groups, a project's name is one level down.
  const cardHeading = hasPins ? "h3" : "h2";
  const CardHeading = cardHeading;
  const eligible = visible.filter(
    (project) => !pendingIds.has(project.id) && project.ownerId === userId,
  );
  const checked = eligible.filter((project) => selection.has(project.id));
  const toTrash = checked.filter((p) => !p.archived);
  const toRestore = checked.filter((p) => p.archived);
  const hiddenCount = selection.size - checked.length;
  const filtering =
    !!query.trim() ||
    !!activeTag ||
    criteria.ownership !== "any" ||
    criteria.storage !== "any" ||
    criteria.days !== 0;
  const searchView = useMemo(
    () =>
      user
        ? visible.filter(
            (p) =>
              p.ownerId === userId &&
              !p.ownerGroupId &&
              localEditTime(p.id, "account:" + user.userId) > 0 &&
              !isSearchDeviceOnly(p.id),
          )
        : [],
    [visible, user?.userId, userId],
  );
  useEffect(() => {
    if (menuProjectId && !visible.some((p) => p.id === menuProjectId))
      setMenuProjectId(null);
  }, [visible, menuProjectId]);
  const recent = desk.opened
    .map((id) => active.find((p) => p.id === id))
    .filter((p): p is Project => !!p && !pendingIds.has(p.id));
  const counts: Record<string, number> = {
    all: active.length + allRemote.length,
    pinned: active.filter((p) => desk.pins.includes(p.id)).length,
    recent: recent.length,
    trash: trashCount,
    ...Object.fromEntries(
      desk.collections.map((c) => [
        "collection:" + c.name,
        active.filter((p) => c.ids.includes(p.id)).length,
      ]),
    ),
  };
  const shared = active.filter((p) => isShared(p, userId)).length;
  if (shared || user) counts.shared = shared;
  const heading = section.startsWith("collection:")
    ? section.slice(11)
    : section === "trash"
      ? ui("Trash")
      : section === "recent"
        ? ui("Recent")
        : section === "pinned"
          ? ui("Pinned")
          : section === "shared"
            ? ui("Shared with me")
            : ui("Projects");
  function manageCollection(
    name: string,
    action: "create" | "rename" | "remove" | "drop",
    data?: string,
  ) {
    const current = "collection:" + name;
    if (action === "drop") {
      const dropped: unknown = JSON.parse(data ?? "[]");
      if (!Array.isArray(dropped)) return;
      const ids = active
        .map((p) => p.id)
        .filter((id) => dropped.includes(id) && !pendingIds.has(id));
      if (
        !ids.length ||
        !updateDesk({
          collections: assignCollection(desk.collections, name, ids),
        })
      )
        return;
      setNotice(addedTo(name, ids.length));
    } else if (action === "create") {
      if (
        !updateDesk({
          collections: assignCollection(desk.collections, name, []),
        })
      )
        return;
      setDrawer(false);
      clearFilters(current);
    } else {
      const next = action === "rename" && data ? "collection:" + data : "all";
      const changed = desk.collections.flatMap((c) =>
        c.name !== name
          ? [c]
          : action === "rename" && data
            ? [{ ...c, name: data }]
            : [],
      );
      if (!updateDesk({ collections: changed })) return;
      if (section === current) clearFilters(next);
      if (savedViews.some((v) => v.criteria?.section === current)) {
        writeViews(
          savedViews.map((v) =>
            v.criteria?.section === current
              ? { ...v, criteria: { ...v.criteria, section: next } }
              : v,
          ),
        );
      }
    }
  }
  function showCollections(rows: Project[]) {
    closeCardMenu();
    setFilingError(false);
    setCollectionName("");
    setCollect(rows);
  }
  function fileProjects(name: string, rows: Project[], remove = false) {
    if (
      !updateDesk({
        collections: assignCollection(
          desk.collections,
          name,
          rows.map((p) => p.id),
          remove,
        ),
      })
    ) {
      setFilingError(true);
      return false;
    }
    setNotice(
      remove
        ? { text: uiFill("Removed from {name}.", { name }) }
        : addedTo(name, rows.length),
    );
    setCollect(null);
    setSelection(new Set());
    setSelectMode(false);
    return true;
  }
  function select(id: string, include: boolean, range = false) {
    setConfirmBulkArchive(false);
    const start = range ? anchor.current : null;
    setSelection((previous) =>
      rangeSelection(eligible, start, id, include, previous),
    );
    anchor.current = id;
  }
  async function undoTrash(undo: string[]) {
    setBulkBusy(true);
    try {
      const current = await store.listProjectsForUser(userId);
      const ids = current
        .filter(
          (p) =>
            p.ownerId === userId &&
            p.archived &&
            undo.includes(p.id) &&
            !deletionIntent(p.id),
        )
        .map((p) => p.id);
      const result = await applyLibraryBulkAction(store, ids, {
        kind: "archive",
        archived: false,
      });
      setNotice(
        result.failures.length
          ? {
              ...failure("Some projects could not be restored."),
              undo: result.failures.map((f) => f.id),
            }
          : { text: uiFill("Restored {n} from trash.", { n: ids.length }) },
      );
      await reload();
    } catch {
      setNotice({
        ...failure("Could not restore the projects. Check Trash."),
        undo,
      });
    } finally {
      setBulkBusy(false);
    }
  }
  function closeCardMenu() {
    menuRef.current
      ?.querySelector<HTMLButtonElement>("[data-testid=project-menu]")
      ?.focus({ preventScroll: true });
    setMenuProjectId(null);
  }
  const runProject = (project: Project, action: ProjectAction) => {
    closeCardMenu();
    setOperation({ project, action });
  };
  function showViews() {
    const node = viewsRef.current;
    if (node) {
      node.open = true;
      node.querySelector("select")?.focus();
    }
  }
  function chooseView(name: string) {
    const view = savedViews.find((item) => item.name === name);
    if (view) {
      setPickedView(name);
      setViewName(name);
      applyView(view);
    }
  }
  const canCreateCopy = active.filter(
    (p) => !isShared(p, userId) && !pendingIds.has(p.id),
  );
  const creation = [
    { label: ui("From template…"), run: () => setTemplatesOpen(true) },
    { label: ui("Import project…"), run: () => setImporting(true) },
    ...(canCreateCopy.length
      ? [
          {
            label: ui("From existing project…"),
            run: () => setDuplicatePicker(true),
          },
        ]
      : []),
    { label: ui("Describe a project…"), run: () => setAssistant(null) },
  ];
  const commands = [
    { label: ui("New project"), run: () => void handleCreate() },
    ...creation,
    {
      label: ui("Search projects"),
      shortcut: "/",
      run: () => searchRef.current?.focus(),
    },
    ...(user && window.__GALLEY_CONFIG__?.managedProvider
      ? [
          {
            label: ui("Search passages"),
            run: () =>
              document
                .querySelector<HTMLButtonElement>(".library-passages")
                ?.click(),
          },
        ]
      : []),
    {
      label: ui(desk.gallery ? "List view" : "Gallery view"),
      run: () => updateDesk({ gallery: !desk.gallery }),
    },
    { label: ui("Saved views"), run: showViews },
    { label: ui("Pinned projects"), run: () => clearFilters("pinned") },
    { label: ui("Trash"), run: () => clearFilters("trash") },
    { label: ui("Storage & recovery"), run: () => setStorage(true) },
    ...(onOpenSettings ? [{ label: ui("Settings"), run: onOpenSettings }] : []),
  ];
  useEffect(() => {
    function dismiss(event: Event) {
      for (const element of [creationRef.current, filterRef.current]) {
        if (element?.open && !element.contains(event.target as Node))
          element.open = false;
      }
    }
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector("dialog[open],[aria-modal=true]") ||
        palette ||
        templatesOpen ||
        importing
      )
        return;
      if (event.key === "Escape") {
        for (const ref of [creationRef, filterRef, viewsRef])
          if (ref.current?.open) {
            ref.current.open = false;
            ref.current.querySelector("summary")?.focus();
            return;
          }
        if (!bulkBusy) {
          setSelection(new Set());
          setSelectMode(false);
          setConfirmBulkArchive(false);
        }
        return;
      }
      if (matchesKeys(event, "Mod-k")) {
        event.preventDefault();
        setMenuProjectId(null);
        setPalette(true);
        return;
      }
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (event.target as HTMLElement)?.closest?.(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    document.addEventListener("keydown", shortcut);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      document.removeEventListener("keydown", shortcut);
      document.removeEventListener("pointerdown", dismiss);
      window.clearTimeout(longPress.current);
      window.clearTimeout(titleClick.current);
    };
  }, [palette, templatesOpen, importing, bulkBusy]);
  const layoutSwitch = (
    <div className="desk-switch">
      <button
        type="button"
        title={ui("List view")}
        aria-label={ui("List view")}
        aria-pressed={!desk.gallery}
        onClick={() => updateDesk({ gallery: false })}
      >
        <DeskIcon icon="list" />
      </button>
      <button
        type="button"
        title={ui("Gallery view")}
        aria-label={ui("Gallery view")}
        aria-pressed={desk.gallery}
        onClick={() => updateDesk({ gallery: true })}
      >
        <DeskIcon icon="gallery" />
      </button>
    </div>
  );
  const orderPicker = (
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
  );

  const noticeBox = notice && (
    <p
      className="library-empty"
      role={notice.failed ? "alert" : undefined}
      data-testid="library-notice"
    >
      {notice.text}
      {!!notice.undo?.length && (
        <button
          type="button"
          disabled={bulkBusy}
          onClick={() => void undoTrash(notice.undo!)}
        >
          {ui("Undo move to trash")}
        </button>
      )}
      <button
        type="button"
        aria-label={ui("Dismiss notice")}
        onClick={() => setNotice(null)}
      >
        ×
      </button>
    </p>
  );

  return (
    <section
      className="library"
      data-testid="library"
      aria-label={ui("Project library")}
    >
      <div className="library-topbar">
        <div className="desk-brand">
          <button
            type="button"
            className="desk-nav-toggle"
            data-collapsed={desk.collapsed}
            aria-label={ui("Open navigation")}
            onClick={() =>
              window.matchMedia("(max-width: 899px)").matches
                ? setDrawer(true)
                : updateDesk({ collapsed: false })
            }
          >
            <DeskIcon icon="menu" />
          </button>
          <div className="brand product-wordmark library-brand">Accapo</div>
        </div>
        <div className="library-topbar-actions">
          <button
            type="button"
            title={ui("Search projects or commands")}
            className="desk-command"
            aria-label={ui("Search projects or commands")}
            onClick={() => setPalette(true)}
          >
            <DeskIcon icon="command" />
            <span>{ui("Commands")}</span>
            <kbd>
              {/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}
            </kbd>
          </button>
          {canGoBackInApp() && (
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
          )}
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
      <div className="desk-frame">
        <LibraryNavigation
          section={section}
          onSection={clearFilters}
          counts={counts}
          collections={desk.collections.map((c) => c.name)}
          onCollection={manageCollection}
          savedViews={savedViews.map((v) => v.name)}
          onView={chooseView}
          onManageViews={showViews}
          onStorage={() => setStorage(true)}
          collapsed={desk.collapsed}
          onCollapse={() => updateDesk({ collapsed: true })}
          drawer={drawer}
          onCloseDrawer={() => setDrawer(false)}
        />
        <main
          className="desk-main"
          data-layout={desk.gallery ? "gallery" : "list"}
          data-selecting={!!selection.size || selectMode}
        >
          <header className="desk-heading">
            <h1 className="library-title">
              <bdi>{heading}</bdi> {!loading && !loadFailed && <span>{total}</span>}
            </h1>
            <div className="desk-create">
              <button
                type="button"
                className="library-action"
                data-testid="library-new-from-template"
                onClick={() => setTemplatesOpen(true)}
              >
                <DeskIcon icon="template" />
                {ui("Templates")}
              </button>
              <button
                type="button"
                className="library-action"
                data-testid="library-import-project"
                onClick={() => setImporting(true)}
                aria-label={ui("Import project")}
              >
                <DeskIcon icon="import" />
                {ui("Import")}
              </button>
              <div className="desk-split">
                <button
                  type="button"
                  className="library-action library-action-primary"
                  data-testid="library-new-project"
                  disabled={busy}
                  onClick={() => void handleCreate()}
                >
                  <DeskIcon icon="plus" />
                  {ui("New project")}
                </button>
                <details ref={creationRef}>
                  <summary role="button" aria-label={ui("More creation options")}>
                    <DeskIcon icon="down" />
                  </summary>
                  <div className="desk-popup">
                    {creation.map((c) => (
                      <button
                        type="button"
                        key={c.label}
                        onClick={() => {
                          if (creationRef.current) {
                            creationRef.current.open = false;
                            creationRef.current
                              .querySelector("summary")
                              ?.focus();
                          }
                          c.run();
                        }}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </details>
              </div>
            </div>
          </header>
          {!canJournal && (
            <p role="status">
              {ui(
                "Browser storage is restricted. Permanent deletion is unavailable. Use Storage & recovery to back up your documents.",
              )}
            </p>
          )}
          {serverCopies === undefined && (
            <p className="library-subtitle" data-testid="library-local-only">
              {ui(
                "These projects live only in this browser. Export a copy before clearing its data.",
              )}
            </p>
          )}
          {!user && !serverCopies && <OfflinePreparation />}
          <div className="desk-search" data-testid="library-controls">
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
                  onKeyDown={(event) => {
                    if (
                      event.key === "Escape" &&
                      query &&
                      !event.nativeEvent.isComposing
                    ) {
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
                    const owned = (
                      await store.listProjectsForUser(userId)
                    ).filter(
                      (project) =>
                        project.ownerId === userId &&
                        !project.ownerGroupId &&
                        localEditTime(project.id, "account:" + user.userId) >
                          0 &&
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
                        showArchived: showArchived || inTrash,
                      }),
                      order,
                    );
                  }}
                />
              )}
            </div>
            <LibraryFilters
              {...{
                criteria,
                setCriteria,
                activeTag,
                setActiveTag,
                allTags,
                filterRef,
                showViews,
              }}
              hasServer={!!serverCopies || allRemote.length > 0}
            />
            {!compact && layoutSwitch}
          </div>
          <div className="desk-controls">
            {!compact && orderPicker}
            <details ref={viewsRef} className="library-views">
              <summary>{ui("Views")}</summary>
              {compact && <div className="desk-view-options">{orderPicker}{layoutSwitch}</div>}
              <div className="library-saved-views">
                <label>
                  {ui("Saved view")}{" "}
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
                    <option value="">{ui("Choose a view")}</option>
                    {savedViews.map((view) => (
                      <option key={view.name}>{view.name}</option>
                    ))}
                  </select>
                </label>
                <input
                  aria-label={ui("New view name")}
                  value={viewName}
                  onChange={(event) => setViewName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing)
                      saveView();
                  }}
                  placeholder={ui("Name this view")}
                />
                {viewName && !viewName.trim() && (
                  <small role="status">
                    {ui("Use a name with at least one visible character.")}
                  </small>
                )}
                <button
                  type="button"
                  disabled={!viewName.trim()}
                  onClick={() => saveView()}
                >
                  {ui("Save view")}
                </button>
                {pickedView && (
                  <>
                    <button
                      type="button"
                      disabled={
                        !viewName.trim() || viewName.trim() === pickedView
                      }
                      onClick={() => saveView(true)}
                    >
                      {ui("Rename view")}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        writeViews(
                          savedViews.filter((v) => v.name !== pickedView),
                        )
                      }
                    >
                      {ui("Remove view")}
                    </button>
                  </>
                )}
                {previousViews && (
                  <button
                    type="button"
                    onClick={() => writeViews(previousViews, true)}
                  >
                    {ui("Undo view change")}
                  </button>
                )}
              </div>
            </details>
            {!inTrash &&
              ((trashCount > 0 && (filtering || !!notice?.undo?.length)) ||
                showArchived) && (
                <label className="library-archived-toggle">
                  <input
                    type="checkbox"
                    data-testid="show-archived"
                    checked={showArchived}
                    onChange={(e) => setShowArchived(e.target.checked)}
                  />{" "}
                  {uiFill("Include trash ({n})", { n: trashCount })}
                </label>
              )}
            {eligible.length > 0 && !selection.size && (
              <button
                type="button"
                className="desk-tool"
                aria-pressed={selectMode}
                onClick={() => setSelectMode(!selectMode)}
              >
                <DeskIcon icon="select" />
                {ui(selectMode ? "Done" : "Select")}
              </button>
            )}
            {selectMode && !bulkBusy && selection.size === 0 && eligible.length > 1 && (
              <button
                type="button"
                className="desk-all"
                aria-label={uiFill("Select all {n} shown", { n: eligible.length })}
                onClick={() => setSelection(new Set(eligible.map((p) => p.id)))}
              >
                {ui("Select all")}
              </button>
            )}
          </div>
          {section === "all" &&
            !filtering &&
            !showArchived &&
            recent.length > 0 && (
              <details
                className="desk-continue"
                open={!desk.hideRecent}
                onToggle={(e) => {
                  if (e.currentTarget.open === desk.hideRecent)
                    updateDesk({ hideRecent: !e.currentTarget.open });
                }}
              >
                <summary>{ui("Continue working")}</summary>
                <div>
                  {recent.slice(0, 3).map((p) => {
                    const saved = reading(p.id);
                    return (
                      <button
                        type="button"
                        key={p.id}
                        onClick={() => {
                          if (saved.remember && saved.last)
                            navigate(
                              routeHref({ kind: "project", id: p.id }) +
                                "#resume",
                            );
                          else onOpen(p.id);
                        }}
                      >
                        {scope && <ProjectThumbnail id={p.id} scope={scope} />}
                        <span>
                          <bdi>{p.name}</bdi>
                          <small>
                            {saved.remember && saved.last
                              ? ui("Resume writing")
                              : p.updatedAt
                                ? formatProjectUpdatedLabel(p.updatedAt)
                                : ui("Open project")}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </details>
            )}
          {currentView && (
            <div className="library-filter-feedback">
              <small>
                <bdi>{currentView.name}</bdi>
                {viewChanged && ` (${ui("modified")})`} ·{" "}
                {currentView.query && (
                  <>
                    “<bdi>{currentView.query}</bdi>” ·{" "}
                  </>
                )}
                {currentView.tag && (
                  <>
                    #<bdi>{currentView.tag}</bdi> ·{" "}
                  </>
                )}
                {ui(currentView.showArchived ? "Including trash" : "Active only")}{" "}
                ·{" "}
                {ui(
                  currentView.order === "name"
                    ? "Name (A–Z)"
                    : "Recently edited",
                )}
              </small>
              {viewChanged && (
                <button type="button" onClick={() => applyView(currentView)}>
                  {ui("Reapply saved view")}
                </button>
              )}
            </div>
          )}
          {filtering && (
            <div className="library-filter-feedback">
              {!loading && (
                <small role="status">
                  {total} / {available} {ui("Projects")}
                </small>
              )}
              {criteria.days !== 0 && (
                <FilterChip
                  label={pastDays(criteria.days)}
                  onRemove={() => setCriteria({ ...criteria, days: 0 })}
                />
              )}
              {criteria.storage !== "any" && (
                <FilterChip
                  label={ui(STORAGE_LABELS[criteria.storage])}
                  onRemove={() => setCriteria({ ...criteria, storage: "any" })}
                />
              )}
              {criteria.ownership !== "any" && (
                <FilterChip
                  label={ui(OWNERSHIP_LABELS[criteria.ownership])}
                  onRemove={() => setCriteria({ ...criteria, ownership: "any" })}
                />
              )}
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  {ui("Clear search")}
                </button>
              )}
              {activeTag && (
                <FilterChip
                  label={activeTag}
                  onRemove={() => {
                    setActiveTag(null);
                    setPickedView("");
                  }}
                />
              )}
              <button type="button" onClick={() => clearFilters()}>
                {ui("Clear filters")}
              </button>
            </div>
          )}
          {allTags.length > 0 && (
            <div
              className="library-tag-filter"
              data-testid="tag-filter"
              role="group"
              aria-label={ui("Filter by tag")}
            >
              {(moreTags ? allTags : allTags.slice(0, 5)).map((tag) => (
                <button
                  key={tag}
                  className="library-tag-chip"
                  data-testid="tag-filter-chip"
                  data-tag={tag}
                  data-active={activeTag === tag ? "true" : undefined}
                  type="button"
                  aria-pressed={activeTag === tag}
                  style={
                    { "--tag-color": tagColor(tag) } as React.CSSProperties
                  }
                  onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                >
                  {tag}
                </button>
              ))}
              {allTags.length > 5 && (
                <button
                  type="button"
                  className="desk-tool"
                  onClick={() => setMoreTags(!moreTags)}
                >
                  {moreTags
                    ? ui("Fewer tags")
                    : uiFill("+{n} tags", { n: allTags.length - 5 })}
                </button>
              )}
            </div>
          )}
          {/* Always present: a live region added with its text is often not read. */}
          <div role="status" className="library-announcements">
            {loading ? (
              <div className="library-loading" data-testid="library-loading">
                {ui("Loading projects…")}
              </div>
            ) : (
              !notice?.failed && noticeBox
            )}
          </div>
          {!loading && (
            <>
              {notice?.failed && noticeBox}
              {loadFailed && (
                <p className="library-empty" data-testid="library-load-failed">
                  <button
                    type="button"
                    onClick={() => {
                      setNotice(null);
                      setLoadAttempt((n) => n + 1);
                    }}
                  >
                    {ui("Try again")}
                  </button>
                </p>
              )}
              {total === 0 &&
                !loadFailed &&
                (projects.length === 0 &&
                !allRemote.length &&
                !filtering &&
                section === "all" ? (
                  <p className="library-empty" data-testid="library-empty">
                    {ui(
                      "Your next document starts here. Choose a template or create a blank project.",
                    )}
                  </p>
                ) : (
                  <div
                    className="library-empty"
                    data-testid="library-no-matches"
                  >
                    {ui(
                      filtering
                        ? "No projects match your search."
                        : inTrash
                          ? "Trash is empty."
                          : section === "pinned"
                            ? "Pin a project to keep it here."
                            : section === "recent"
                              ? "Projects you open in this browser will appear here."
                              : section.startsWith("collection:")
                                ? "Drag a project here from All projects, or use Add to collection in a project menu."
                                : "No projects in this view.",
                    )}
                    {!inTrash && !showArchived && trashCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowArchived(true)}
                      >
                        {ui("Include trash in results")}
                      </button>
                    )}
                    {section !== "all" && (
                      <button type="button" onClick={() => clearFilters("all")}>
                        {ui("Show all projects")}
                      </button>
                    )}
                  </div>
                ))}
              {(selection.size > 0 || bulkBusy) && (
                <div
                  className="library-bulk"
                  role="group"
                  aria-label={ui("Organize selected projects")}
                >
                  <button
                    type="button"
                    disabled={bulkBusy || checked.length === eligible.length}
                    onClick={() => {
                      setConfirmBulkArchive(false);
                      setSelection(new Set(eligible.map((p) => p.id)));
                    }}
                  >
                    {uiFill("Select all {n} shown", { n: eligible.length })}
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy || !eligible.length}
                    onClick={() => {
                      setConfirmBulkArchive(false);
                      setSelection(
                        new Set(
                          eligible
                            .filter((p) => !selection.has(p.id))
                            .map((p) => p.id),
                        ),
                      );
                    }}
                  >
                    {ui("Invert selection")}
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy || selection.size === 0}
                    onClick={() => {
                      setConfirmBulkArchive(false);
                      setSelection(new Set());
                    }}
                  >
                    {ui("Clear selection")}
                  </button>
                  <span role="status">
                    {uiFill("{n} selected", { n: selection.size })}
                    {!!toRestore.length &&
                      !!toTrash.length &&
                      " · " +
                        uiFill("{active} active, {trashed} in trash", {
                          active: toTrash.length,
                          trashed: toRestore.length,
                        })}
                    {!!hiddenCount &&
                      !bulkBusy &&
                      " · " +
                        ui("Some projects became unavailable. Select again.")}
                    {bulkBusy && bulkProgress
                      ? " · " +
                        uiFill("{done}/{total} processed · {failed} failed", {
                          done: bulkProgress.completed,
                          total: bulkProgress.total,
                          failed: bulkProgress.failures.length,
                        })
                      : ""}
                  </span>
                  <input
                    aria-label={ui("Tag selected projects")}
                    placeholder={ui("Tag selected")}
                    disabled={bulkBusy}
                    value={bulkTag}
                    onChange={(event) => setBulkTag(event.target.value)}
                  />
                  {bulkTag && !bulkTag.trim() && (
                    <small role="status">
                      {ui("A tag cannot contain only spaces.")}
                    </small>
                  )}
                  {bulkTag && (
                    <button
                      type="button"
                      disabled={bulkBusy}
                      onClick={() => setBulkTag("")}
                    >
                      {ui("Clear tag")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={
                      bulkBusy ||
                      !!hiddenCount ||
                      !selection.size ||
                      !bulkTag.trim()
                    }
                    onClick={() => void runBulk({ kind: "tag", tag: bulkTag })}
                  >
                    {ui("Add tag")}
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy || !!hiddenCount || !toTrash.length}
                    onClick={() => setConfirmBulkArchive(true)}
                  >
                    {ui("Move selected to trash")}
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy || !!hiddenCount}
                    onClick={() => showCollections(checked)}
                  >
                    {ui("Collection…")}
                  </button>
                  <button
                    type="button"
                    disabled={
                      bulkBusy ||
                      !!hiddenCount ||
                      checked.some((p) => isShared(p, userId) || p.archived)
                    }
                    onClick={async () => {
                      setBulkBusy(true);
                      try {
                        const mod =
                          await import("../library-project-action.js");
                        await mod.exportLibraryProjects(checked);
                        setNotice({
                          text: ui(
                            checked.length > 1
                              ? "Backup downloaded. Import the same file to restore a project from it."
                              : "Backup downloaded.",
                          ),
                        });
                        setSelection(new Set());
                        setSelectMode(false);
                      } catch (error) {
                        setNotice(
                          failureOf(error, "Could not export projects."),
                        );
                      } finally {
                        setBulkBusy(false);
                      }
                    }}
                  >
                    {ui("Export")}
                  </button>
                  {toRestore.length > 0 && (
                    <button
                      type="button"
                      disabled={bulkBusy || !!hiddenCount}
                      onClick={() =>
                        void runBulk({ kind: "archive", archived: false })
                      }
                    >
                      {ui("Restore selected")}
                    </button>
                  )}
                  {confirmBulkArchive && !hiddenCount && toTrash.length > 0 && (
                    <div role="group" aria-label={ui("Confirm selected trash")}>
                      <p>
                        {uiFill(
                          toTrash.length === 1
                            ? "Move 1 selected project to recoverable trash: {list}. Documents and history are kept until permanent deletion."
                            : "Move {n} selected projects to recoverable trash: {list}. Documents and history are kept until permanent deletion.",
                          {
                            n: toTrash.length,
                            list: shortList(toTrash.map((p) => p.name)),
                          },
                        )}
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          void runBulk({ kind: "archive", archived: true })
                        }
                      >
                        {ui("Confirm move to trash")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmBulkArchive(false)}
                      >
                        {ui("Cancel")}
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="library-grid" data-testid="library-grid">
                {entries.map((entry, index) => {
                  if ("remote" in entry) {
                    const c = entry.remote;
                    return (
                      <RemoteCard
                        key={c.projectId}
                        c={c}
                        restoringId={restoringId}
                        heading={cardHeading}
                        serverCopy={!!serverCopies}
                        open={() =>
                          serverCopies
                            ? void handleRestore(c)
                            : onOpenConnected?.(c.projectId)
                        }
                      />
                    );
                  }
                  const project = entry.project;
                  const owned = project.ownerId === userId;
                  const canManage = owned && !pendingIds.has(project.id);
                  const personal =
                    canManage && !project.archived && !project.ownerGroupId;
                  const pinned = desk.pins.includes(project.id);
                  const canAsk =
                    personal &&
                    !isSearchDeviceOnly(project.id) &&
                    (!user || searchView.includes(project));
                  const state = serverCopies?.states.get(project.id) ?? "local";

                  const openMenu = () => setMenuProjectId(project.id);
                  return (
                    <Fragment key={project.id}>
                      {hasPins &&
                        (index === 0 ||
                          desk.pins.includes(visible[index - 1]!.id) !==
                            pinned) && (
                          <h2 className="desk-row-label">
                            {ui(pinned ? "Pinned" : "All other projects")}
                          </h2>
                        )}
                      <article
                        key={project.id}
                        className={`library-card${project.archived === true ? " library-card-archived" : ""}`}
                        data-testid="project-card"
                        data-selected={selection.has(project.id) || undefined}
                        data-menu={menuProjectId === project.id || undefined}
                        draggable={
                          !project.archived && !renamingId && !menuProjectId
                        }
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "copy";
                          const ids = selection.has(project.id)
                            ? toTrash.map((p) => p.id)
                            : [project.id];
                          e.dataTransfer.setData(
                            "application/x-accapo-project",
                            JSON.stringify(ids),
                          );
                          if (ids.length > 1)
                            showDragCount(e.dataTransfer, ids.length);
                        }}
                        onContextMenu={(e) => {
                          if (touched.current) {
                            e.preventDefault();
                            return;
                          }
                          if (
                            renamingId ||
                            confirmingLocal ||
                            confirmingDeleteId
                          )
                            return;
                          e.preventDefault();
                          openMenu();
                        }}
                        data-project-id={project.id}
                        data-archived={
                          project.archived === true ? "true" : undefined
                        }
                      >
                        {owned && (
                          <label className="library-card-selection">
                            <input
                              type="checkbox"
                              aria-label={`${ui("Select")} ${project.name}`}
                              data-testid="select-project"
                              checked={selection.has(project.id)}
                              disabled={bulkBusy || pendingIds.has(project.id)}
                              onChange={(event) =>
                                select(
                                  project.id,
                                  event.target.checked,
                                  (event.nativeEvent as MouseEvent).shiftKey,
                                )
                              }
                            />
                          </label>
                        )}
                        {!project.archived && (
                          <ReviewCue
                            id={project.id}
                            open={() => onOpen(project.id)}
                          />
                        )}
                        <div className="library-card-body">
                          {scope && (
                            <ProjectThumbnail id={project.id} scope={scope} />
                          )}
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
                                    void commitRename(project, true);
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    cancelRename(project.id);
                                  }
                                }}
                              />
                            ) : (
                              <CardHeading className="library-card-name">
                                <bdi
                                  className="desk-title"
                                  onClick={(e) => {
                                    window.clearTimeout(titleClick.current);
                                    if (
                                      (selectMode ||
                                        selection.size ||
                                        e.shiftKey) &&
                                      canManage
                                    ) {
                                      if (!bulkBusy)
                                        select(
                                          project.id,
                                          !selection.has(project.id),
                                          e.shiftKey,
                                        );
                                      return;
                                    }
                                    if (
                                      !pendingIds.has(project.id) &&
                                      !confirmingDeleteId &&
                                      !confirmingLocal
                                    )
                                      titleClick.current = window.setTimeout(
                                        () => onOpen(project.id),
                                        245,
                                      );
                                  }}
                                  onDoubleClick={() => {
                                    window.clearTimeout(titleClick.current);
                                    if (
                                      canManage &&
                                      !selection.size &&
                                      !selectMode
                                    )
                                      beginRename(project);
                                  }}
                                >
                                  {project.name}
                                </bdi>
                              </CardHeading>
                            )}
                            <p className="library-card-meta">
                              {sampleId === project.id && (
                                <strong className="library-sample">
                                  {ui("Sample")}
                                </strong>
                              )}
                              {project.updatedAt !== undefined &&
                              Number.isFinite(
                                new Date(project.updatedAt).getTime(),
                              ) ? (
                                <time
                                  dateTime={new Date(
                                    project.updatedAt,
                                  ).toISOString()}
                                  title={new Date(
                                    project.updatedAt,
                                  ).toLocaleString(uiLocale)}
                                >
                                  {formatProjectUpdatedLabel(project.updatedAt)}
                                </time>
                              ) : (
                                ui("Typst project")
                              )}
                              {project.archived === true ? " · " + ui("In trash") : ""}
                              {serverCopies?.copies != null && (
                                <button
                                  type="button"
                                  data-testid="server-copy-state"
                                  className="desk-sync"
                                  data-state={state}
                                  onClick={() => setStorage(project)}
                                >
                                  <DeskIcon
                                    icon={
                                      state === "server"
                                        ? "check"
                                        : state === "local"
                                          ? "device"
                                          : state === "uploading"
                                            ? "uploading"
                                            : "warn"
                                    }
                                  />
                                  {ui(SERVER_COPY_LABELS[state])}
                                </button>
                              )}
                            </p>
                            {(project.tags ?? []).length > 0 && (
                              <div
                                className="library-card-tags"
                                data-testid="project-tags"
                              >
                                {project.tags!.slice(0, 3).map((tag) => (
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
                                {project.tags!.length > 3 && (
                                  <span className="library-card-tag">
                                    +{project.tags!.length - 3}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        {!deletionIntent(project.id) &&
                          renamingId !== project.id &&
                          confirmingLocal !== project.id &&
                          confirmingDeleteId !== project.id && (
                            <button
                              className="library-card-open"
                              data-testid="open-project"
                              type="button"
                              aria-label={`${ui(sampleId === project.id ? "Open example" : "Open")} ${project.name}`}
                              onPointerDown={(event) => {
                                touched.current = false;
                                if (
                                  event.pointerType === "touch" &&
                                  canManage &&
                                  !bulkBusy
                                )
                                  longPress.current = window.setTimeout(() => {
                                    touched.current = true;
                                    select(
                                      project.id,
                                      !selection.has(project.id),
                                    );
                                  }, 500);
                              }}
                              onPointerCancel={() =>
                                window.clearTimeout(longPress.current)
                              }
                              onPointerUp={() =>
                                window.clearTimeout(longPress.current)
                              }
                              onPointerLeave={() =>
                                window.clearTimeout(longPress.current)
                              }
                              onKeyDown={(event) => {
                                if (!canManage || bulkBusy) return;
                                if (event.key === "F2") {
                                  event.preventDefault();
                                  beginRename(project);
                                }
                                if (event.key === " ") {
                                  event.preventDefault();
                                  select(
                                    project.id,
                                    !selection.has(project.id),
                                    event.shiftKey,
                                  );
                                }
                              }}
                              onClick={(e) => {
                                if (touched.current) {
                                  touched.current = false;
                                  return;
                                }
                                if (
                                  canManage &&
                                  (selectMode || selection.size || e.shiftKey)
                                ) {
                                  if (!bulkBusy)
                                    select(
                                      project.id,
                                      !selection.has(project.id),
                                      e.shiftKey,
                                    );
                                } else onOpen(project.id);
                              }}
                            />
                          )}
                        <div
                          className="library-card-menu-wrap"
                          ref={
                            menuProjectId === project.id ? menuRef : undefined
                          }
                        >
                          {!project.archived && !pendingIds.has(project.id) && (
                            <button
                              type="button"
                              className="desk-pin"
                              aria-label={uiFill(
                                pinned ? "Unpin {name}" : "Pin {name}",
                                { name: project.name },
                              )}
                              title={ui(pinned ? "Unpin" : "Pin")}
                              aria-pressed={pinned}
                              onClick={() => togglePin(project.id)}
                            >
                              <DeskIcon icon="pin" filled={pinned} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="library-card-menu-trigger"
                            data-testid="project-menu"
                            disabled={
                              confirmingDeleteId === project.id ||
                              confirmingLocal === project.id
                            }
                            aria-label={`${ui("Actions for")} ${project.name}`}
                            aria-expanded={menuProjectId === project.id}
                            aria-controls={`project-actions-${project.id}`}
                            onClick={() =>
                              setMenuProjectId(
                                menuProjectId === project.id
                                  ? null
                                  : project.id,
                              )
                            }
                          >
                            ⋮
                          </button>
                          {menuProjectId === project.id && (
                            <>
                              <div
                                className="desk-scrim"
                                onClick={closeCardMenu}
                              />
                              <div
                                ref={popupRef}
                                onKeyDown={(event) => {
                                  if (
                                    event.key !== "Tab" ||
                                    window.innerWidth > 699
                                  )
                                    return;
                                  const items = Array.from(
                                    event.currentTarget.querySelectorAll<HTMLElement>(
                                      "a,button:not(:disabled),input,summary",
                                    ),
                                  ).filter(
                                    (item) => item.getClientRects().length,
                                  );
                                  const next = event.shiftKey
                                    ? items.at(-1)
                                    : items[0];
                                  if (
                                    event.target ===
                                    (event.shiftKey ? items[0] : items.at(-1))
                                  ) {
                                    event.preventDefault();
                                    next?.focus();
                                  }
                                }}
                                className="library-card-menu"
                                id={`project-actions-${project.id}`}
                                role="group"
                                aria-label={`${ui("Actions for")} ${project.name}`}
                              >
                                <div className="desk-sheet-title">
                                  <bdi>{project.name}</bdi>
                                  <button
                                    type="button"
                                    aria-label={ui("Close project actions")}
                                    onClick={closeCardMenu}
                                  >
                                    ×
                                  </button>
                                </div>
                                {!pendingIds.has(project.id) && (
                                  <>
                                    <a
                                      href={withBase(
                                        routeHref({
                                          kind: "project",
                                          id: project.id,
                                        }),
                                      )}
                                      target="_blank"
                                      rel="noopener"
                                      onClick={() => setMenuProjectId(null)}
                                    >
                                      {ui("Open in new tab")}
                                    </a>
                                    {!project.archived && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          togglePin(project.id);
                                          setMenuProjectId(null);
                                        }}
                                      >
                                        {ui(pinned ? "Unpin" : "Pin project")}
                                      </button>
                                    )}
                                  </>
                                )}
                                {canManage && (
                                  <button
                                    type="button"
                                    data-testid="rename-project"
                                    onClick={() => {
                                      setMenuProjectId(null);
                                      beginRename(project);
                                    }}
                                  >
                                    {ui("Rename")} <kbd>F2</kbd>
                                  </button>
                                )}
                                {personal && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        runProject(project, "duplicate")
                                      }
                                    >
                                      {ui("Duplicate…")}
                                    </button>
                                    <hr />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        runProject(project, "share")
                                      }
                                    >
                                      {ui("Share…")}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        runProject(project, "export")
                                      }
                                    >
                                      {ui("Export…")}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        runProject(project, "template")
                                      }
                                    >
                                      {ui("Save as template…")}
                                    </button>
                                    <hr />
                                    {canAsk && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          closeCardMenu();
                                          setAssistant(project);
                                        }}
                                      >
                                        {ui("Summarize & organize…")}
                                      </button>
                                    )}
                                  </>
                                )}
                                {!pendingIds.has(project.id) &&
                                  !project.archived && (
                                    <button
                                      type="button"
                                      onClick={() => showCollections([project])}
                                    >
                                      {ui("Add to collection…")}
                                    </button>
                                  )}
                                {canManage &&
                                  project.archived &&
                                  !deletionIntent(project.id) && (
                                    <button
                                      type="button"
                                      data-testid="archive-project"
                                      aria-label={`${ui("Restore")} ${project.name}`}
                                      onClick={() => {
                                        setMenuProjectId(null);
                                        void handleSetArchived(
                                          project.id,
                                          false,
                                        );
                                      }}
                                    >
                                      {ui("Restore")}
                                    </button>
                                  )}
                                {canManage && (
                                  <details className="library-tag-editor">
                                    <summary data-testid="edit-tags">
                                      {ui("Edit tags")}
                                    </summary>
                                    {(project.tags ?? []).map((tag) => (
                                      <button
                                        key={tag}
                                        type="button"
                                        data-testid="remove-tag"
                                        aria-label={uiFill(
                                          "Remove tag {tag} from {name}",
                                          { tag, name: project.name },
                                        )}
                                        onClick={() =>
                                          void handleRemoveTag(project, tag)
                                        }
                                      >
                                        {tag} <span aria-hidden="true">×</span>
                                      </button>
                                    ))}
                                    <AddTagForm
                                      project={project}
                                      onAdd={handleAddTag}
                                    />
                                  </details>
                                )}
                                {personal && (
                                  <>
                                    <hr />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        runProject(project, "history")
                                      }
                                    >
                                      {ui("Version history")}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        runProject(project, "details")
                                      }
                                    >
                                      {ui("Project details")}
                                    </button>
                                  </>
                                )}
                                {owned &&
                                  serverCopies !== undefined &&
                                  !deletionIntent(project.id) &&
                                  serverCopies.copies?.find(
                                    (c) => c.projectId === project.id,
                                  )?.kind !== "connector" && (
                                    <button
                                      type="button"
                                      data-testid="toggle-server-copy"
                                      disabled={changingStorage}
                                      onClick={() => {
                                        setMenuProjectId(null);
                                        if (
                                          serverCopies.isLocalOnly(project.id)
                                        )
                                          void handleSetLocalOnly(
                                            project,
                                            false,
                                          );
                                        else setConfirmingLocal(project.id);
                                      }}
                                    >
                                      {ui(
                                        serverCopies.isLocalOnly(project.id)
                                          ? "Keep a copy on this server"
                                          : "Keep only in this browser",
                                      )}
                                    </button>
                                  )}
                                {owned && (
                                  <button
                                    type="button"
                                    className="library-card-delete"
                                    data-testid="delete-project"
                                    aria-label={`${ui(project.archived ? "Delete permanently" : "Move to trash")} ${project.name}`}
                                    onClick={() => {
                                      setMenuProjectId(null);
                                      setDeleteServerToo(
                                        deletionIntent(project.id)?.remote ??
                                          false,
                                      );
                                      setUnverified(false);
                                      setAcceptLoss(false);
                                      setConfirmingDeleteId(project.id);
                                    }}
                                  >
                                    {ui(
                                      project.archived
                                        ? "Delete permanently"
                                        : "Move to trash",
                                    )}
                                  </button>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                        {confirmingLocal === project.id &&
                          !deletionIntent(project.id) && (
                            <div
                              className="library-card-confirm"
                              role="group"
                              aria-label={ui("Remove the server copy")}
                              onKeyDown={(e) => {
                                if (e.key === "Escape")
                                  setConfirmingLocal(null);
                              }}
                            >
                              <span>
                                {ui(
                                  "Finish editing on other devices and back up first. This removes the server copy after checking this browser. Changes on another device during the switch may be lost.",
                                )}
                              </span>
                              <button
                                className="library-card-delete-cancel"
                                autoFocus
                                type="button"
                                onClick={() => setConfirmingLocal(null)}
                              >
                                {ui("Cancel")}
                              </button>
                              <button
                                className="library-card-delete-confirm"
                                type="button"
                                data-testid="confirm-keep-local"
                                disabled={changingStorage}
                                onClick={() => {
                                  setConfirmingLocal(null);
                                  void handleSetLocalOnly(project, true);
                                }}
                              >
                                {ui("Verify and remove server copy")}
                              </button>
                            </div>
                          )}
                        {confirmingDeleteId === project.id && (
                          <div
                            className="library-card-confirm"
                            data-testid="delete-confirm"
                            role="group"
                            aria-label={`${ui(project.archived ? "Delete permanently" : "Move to trash")} ${project.name}?`}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                cancelDelete();
                              }
                            }}
                          >
                            <span className="library-card-confirm-text">
                              {uiFill(
                                project.archived
                                  ? "Permanently remove “{name}”, including this browser’s document, assets and saved history? This cannot be undone."
                                  : "Move “{name}” to recoverable trash? Its document and history will be kept.",
                                { name: project.name },
                              )}
                            </span>
                            {project.archived &&
                              (serverCopies || beforeDelete) && (
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={deleteServerToo}
                                    disabled={
                                      !!deletionIntent(project.id) ||
                                      deletingId !== null
                                    }
                                    onChange={(event) =>
                                      setDeleteServerToo(event.target.checked)
                                    }
                                  />
                                  {ui(
                                    "Also revoke sharing and delete the server copy if present. Leave unchecked to remove this browser’s copy only.",
                                  )}
                                </label>
                              )}
                            {project.archived &&
                              !deletionIntent(project.id) && (
                                <>
                                  <button
                                    type="button"
                                    disabled={backingUp !== null}
                                    onClick={() =>
                                      void backUp(project, () =>
                                        setNotice(
                                          failure(
                                            "Could not prepare a complete backup. Open the document to check missing files.",
                                          ),
                                        ),
                                      )
                                    }
                                  >
                                    {ui(
                                      backingUp === project.id
                                        ? "Preparing backup…"
                                        : "Back up files and device-only history",
                                    )}
                                  </button>
                                  {unverified && !deleteServerToo && (
                                    <label>
                                      <input
                                        type="checkbox"
                                        checked={acceptLoss}
                                        onChange={(event) =>
                                          setAcceptLoss(event.target.checked)
                                        }
                                      />
                                      {ui(
                                        "This may be the only copy. Permanently delete it anyway.",
                                      )}
                                    </label>
                                  )}
                                </>
                              )}
                            {(deletionPending.includes(project.id) ||
                              deletionIntent(project.id)) && (
                              <p role="status">
                                {ui(
                                  "Local cleanup is pending. Close other tabs with this project and retry permanent deletion.",
                                )}
                              </p>
                            )}
                            <div className="library-card-confirm-buttons">
                              <button
                                className="library-card-delete-confirm"
                                data-testid="delete-project-confirm"
                                type="button"
                                disabled={
                                  deletingId !== null ||
                                  (!!project.archived && !canJournal)
                                }
                                aria-label={`${ui(project.archived ? "Delete permanently" : "Move to trash")} ${project.name}`}
                                onClick={() => void handleDelete(project.id)}
                              >
                                {ui(
                                  deletingId === project.id
                                    ? project.archived
                                      ? "Deleting…"
                                      : "Moving to trash…"
                                    : project.archived
                                      ? "Delete permanently"
                                      : "Move to trash",
                                )}
                              </button>
                              <button
                                className="library-card-delete-cancel"
                                data-testid="delete-project-cancel"
                                type="button"
                                autoFocus
                                aria-label={ui("Cancel")}
                                onClick={cancelDelete}
                              >
                                {ui("Cancel")}
                              </button>
                            </div>
                          </div>
                        )}
                      </article>
                    </Fragment>
                  );
                })}
              </div>
            </>
          )}
        </main>
      </div>
      {palette && (
        <LibraryPalette
          commands={commands}
          projects={[
            ...active
              .filter((p) => !pendingIds.has(p.id))
              .map((p) => ({
                id: p.id,
                name: p.name,
                run: () => onOpen(p.id),
              })),
            ...allRemote.map((p) => ({
              id: p.projectId,
              name: (p.name ?? p.projectId) + " · " + ui("Not on this device"),
              run: () =>
                serverCopies
                  ? void handleRestore(p)
                  : onOpenConnected?.(p.projectId),
            })),
          ]}
          onClose={() => setPalette(false)}
        />
      )}
      {collect && (
        <DeskDialog
          title={ui("Organize in collections")}
          close={() => setCollect(null)}
        >
          {filingError && (
            <p role="alert">
              {ui(
                "Could not save this collection. Check browser storage and retry.",
              )}
            </p>
          )}
          <p>
            {collect.length === 1 ? (
              <bdi>{collect[0]?.name}</bdi>
            ) : (
              uiFill("{n} selected projects", { n: collect.length })
            )}{" "}
            · {ui("Saved in this browser")}
          </p>
          {desk.collections.map((c) => {
            const included = collect.every((p) => c.ids.includes(p.id));
            return (
              <button
                className="desk-choice"
                type="button"
                key={c.name}
                onClick={() => fileProjects(c.name, collect, included)}
              >
                <bdi>{c.name}</bdi>
                <span>{ui(included ? "Remove" : "Add")}</span>
              </button>
            );
          })}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (collectionName.trim()) fileProjects(collectionName, collect);
            }}
          >
            <label>
              {ui("New collection")}
              <input
                value={collectionName}
                maxLength={60}
                onChange={(e) => setCollectionName(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className="library-action library-action-primary"
              disabled={!collectionName.trim()}
            >
              {ui("Add")}
            </button>
          </form>
        </DeskDialog>
      )}
      {duplicatePicker && (
        <DeskDialog
          title={ui("Choose a project to duplicate")}
          close={() => setDuplicatePicker(false)}
        >
          {canCreateCopy.map((p) => (
            <button
              type="button"
              className="desk-choice"
              key={p.id}
              onClick={() => {
                setDuplicatePicker(false);
                runProject(p, "duplicate");
              }}
            >
              {p.name}
            </button>
          ))}
        </DeskDialog>
      )}
      {operation && (
        <Suspense fallback={<p role="status">{ui("Opening…")}</p>}>
          <LibraryProjectAction
            key={operation.project.id + operation.action}
            {...operation}
            userId={userId}
            onClose={() => setOperation(undefined)}
            onOpen={onOpen}
          />
        </Suspense>
      )}
      {assistant !== undefined && (
        <Suspense fallback={<p role="status">{ui("Opening…")}</p>}>
          <LibraryAssistant
            key={assistant?.id ?? "new"}
            project={assistant}
            userId={userId}
            onClose={() => setAssistant(undefined)}
            collections={desk.collections.map((c) => c.name)}
            onCollect={async (name) => {
              if (assistant && !fileProjects(name, [assistant])) {
                const { AssistantError } =
                  await import("../library-assistant.js");
                throw new AssistantError(
                  "Could not save this collection. Check browser storage and try again.",
                );
              }
            }}
            onTag={async (tags) => {
              if (!assistant) return;
              const helper: typeof import("../library-assistant.js") =
                await import("../library-assistant.js");
              let applied = 0;
              try {
                for (const tag of tags) {
                  helper.assertAssistantProfile(userId, scope);
                  await store.updateProject(assistant.id, {
                    tagAction: { kind: "add", tag },
                    updatedAt: Date.now(),
                  });
                  applied++;
                }
              } catch {
                throw new helper.AssistantError(
                  "Saved " +
                    applied +
                    " of " +
                    tags.length +
                    " tags. Check storage and retry to finish.",
                );
              } finally {
                await reload().catch(() =>
                  setNotice(failure("Reload to see the latest tags.")),
                );
              }
            }}
          />
        </Suspense>
      )}
      {storage && (
        <DeskDialog
          title={ui("Storage & recovery")}
          close={() => setStorage(null)}
        >
          {storage === true ? (
            <>
              <p>
                {ui(
                  "Export a backup from a project’s menu. Use Import to restore one. From a backup of several projects, choose the project to import. Visit Trash to restore removed projects.",
                )}
              </p>
              <div className="desk-button-row">
                <button
                  type="button"
                  className="library-action"
                  onClick={() => {
                    setStorage(null);
                    setImporting(true);
                  }}
                >
                  {ui("Import backup")}
                </button>
                <button
                  type="button"
                  className="library-action"
                  onClick={() => {
                    setStorage(null);
                    clearFilters("trash");
                  }}
                >
                  {ui("Trash")} ({trashCount})
                </button>
              </div>
            </>
          ) : (
            <>
              <h3>{storage.name}</h3>
              <p>
                {ui(
                  SERVER_COPY_LABELS[
                    serverCopies?.states.get(storage.id) ?? "local"
                  ],
                )}
                .{" "}
                {ui(
                  serverCopies?.states.get(storage.id) === "assets"
                    ? "Open this project to retry missing assets."
                    : "Export a backup to keep an independent copy.",
                )}
              </p>
              {!isShared(storage, userId) && !pendingIds.has(storage.id) && (
                <button
                  type="button"
                  className="library-action"
                  onClick={() => {
                    setStorage(null);
                    runProject(storage, "export");
                  }}
                >
                  {ui("Export backup")}
                </button>
              )}
            </>
          )}
          {storage !== true &&
            storage.ownerId === userId &&
            serverCopies &&
            !pendingIds.has(storage.id) &&
            serverCopies.copies?.find((c) => c.projectId === storage.id)
              ?.kind !== "connector" && (
              <button
                type="button"
                className="desk-choice"
                disabled={changingStorage}
                onClick={() => {
                  setStorage(null);
                  if (serverCopies.isLocalOnly(storage.id))
                    void handleSetLocalOnly(storage, false);
                  else setConfirmingLocal(storage.id);
                }}
              >
                {ui(
                  serverCopies.isLocalOnly(storage.id)
                    ? "Keep a copy on this server"
                    : "Keep only in this browser",
                )}
              </button>
            )}
          {storage === true && serverCopies && (
            <div>
              {active
                .filter((p) =>
                  ["assets", "unconfirmed"].includes(
                    serverCopies.states.get(p.id) ?? "",
                  ),
                )
                .map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    className="desk-choice"
                    onClick={() => onOpen(p.id)}
                  >
                    {p.name} ·{" "}
                    {ui(SERVER_COPY_LABELS[serverCopies.states.get(p.id)!])}
                  </button>
                ))}
            </div>
          )}
          {storage === true && recovery && (
            <details
              onToggle={(event) => {
                if (!event.currentTarget.open) return;
                setRecoveryStatus({ text: ui("Looking for projects…") });
                void recovery
                  .list()
                  .then((found) => {
                    setRecoverable(found);
                    setRecoveryStatus(null);
                  })
                  .catch(() =>
                    setRecoveryStatus({
                      text: ui(
                        "Could not read the projects in this browser. Close and open this section to try again.",
                      ),
                      failed: true,
                    }),
                  );
              }}
            >
              <summary>{ui("Recover projects from this browser")}</summary>
              <p>
                {ui(
                  "Choose a project from an earlier local profile to add it to this library. Recovered projects stay in this browser until you enable a server copy.",
                )}
              </p>
              {recoveryStatus && (
                <p role={recoveryStatus.failed ? "alert" : "status"}>
                  {recoveryStatus.text}
                </p>
              )}
              {recoverable?.length === 0 && !recoveryStatus && (
                <p>{ui("No other local projects found.")}</p>
              )}
              {recoverable?.map((project) => (
                <div key={project.id}>
                  {!canJournal && (
                    <button
                      type="button"
                      disabled={backingUp !== null}
                      onClick={() => {
                        setRecoveryStatus(null);
                        void backUp(project, () =>
                          setRecoveryStatus({
                            text: ui(
                              "Could not read all the project files. Restore browser access and retry.",
                            ),
                            failed: true,
                          }),
                        );
                      }}
                    >
                      {backingUp === project.id
                        ? ui("Preparing backup…")
                        : uiFill("Back up {name}", { name: project.name })}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={
                      (!canJournal && !!serverCopies) ||
                      !!deletionIntent(project.id)
                    }
                    onClick={async () => {
                      setRecoveryStatus(null);
                      try {
                        await recovery.recover(project);
                        await reload();
                        setRecoverable(await recovery.list());
                        setStorage(null);
                        clearFilters("all");
                      } catch {
                        setRecoveryStatus({
                          text: ui(
                            "Could not recover the project. Its stored document is still in this browser.",
                          ),
                          failed: true,
                        });
                      }
                    }}
                  >
                    {uiFill("Recover {name}", { name: project.name })}
                  </button>
                </div>
              ))}
            </details>
          )}
        </DeskDialog>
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
  /** Resolves to false when the tag was not saved. */
  onAdd: (project: Project, raw: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState("");
  return (
    <form
      className="library-card-addtag"
      data-testid="add-tag-form"
      onSubmit={(e) => {
        e.preventDefault();
        void onAdd(project, value).then((added) => {
          if (added) setValue("");
        });
      }}
    >
      <input
        className="library-card-addtag-input"
        data-testid="add-tag-input"
        type="text"
        value={value}
        placeholder={ui("+ tag")}
        aria-label={uiFill("Add a tag to {name}", { name: project.name })}
        onChange={(e) => setValue(e.target.value)}
      />
    </form>
  );
}

/** The browser would draw only the card under the pointer. */
function showDragCount(transfer: DataTransfer, count: number) {
  const label = document.createElement("div");
  label.className = "desk-drag-count";
  label.textContent = statusCount(count, "project");
  document.body.append(label);
  transfer.setDragImage(label, 0, 0);
  // The browser copies the label once this event is over.
  setTimeout(() => label.remove());
}

function ReviewCue({ id, open }: { id: string; open: () => void }) {
  const [saved] = useState(() => reading(id).tasks);
  return saved && saved.open > 0 ? (
    <button
      type="button"
      onClick={() => {
        requestReviews(id);
        open();
      }}
    >
      {uiFill("{n} open comments at last visit · Check", { n: saved.open })}
    </button>
  ) : null;
}
