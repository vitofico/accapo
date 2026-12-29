import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  IdbVersionStore,
  VersionCursor,
  VersionMetadata,
} from "../idb-version-store.js";
import type { ProjectId, Version, VersionStore } from "@galley/shared";
import { ui, uiLocale } from "../ui-locale.js";
import "./history-panel.css";
import type { RestoreSettings } from "../complete-version.js";

/**
 * Version-history timeline (roadmap #12.6).
 *
 * INJECTION-ONLY: the `VersionStore` and `projectId` arrive via props, and every
 * mutation is surfaced as a CALLBACK — this panel performs NO restore/materialize
 * logic itself (Architect ruling). It only reads the version list on mount and
 * emits `onRestore` / `onCompare` / `onSaveVersion`; the coordinator wires
 * materialize-on-save and restore-as-CRDT-transaction in the integration sweep.
 * No concrete store import, no routing, no module-scope side effects — so it is
 * unit-testable with an in-memory store. The non-trivial pieces (display order,
 * compare eligibility) are factored into the pure helpers below and covered
 * directly.
 */
export interface HistoryPanelProps {
  store: VersionStore &
    Partial<
      Pick<IdbVersionStore, "listVersionPage" | "listVersionMetadata">
    >;
  projectId: ProjectId;
  /** Emit the version id to restore. (Host applies it; the panel does not.)
   * Resolves once the restore succeeded or failed; the host explains a failure. */
  onRestore: (
    versionId: string,
    settings?: RestoreSettings,
  ) => Promise<boolean>;
  /** False for viewers: Restore is disabled and the panel says why. */
  canRestore?: boolean;
  /** When supplied, the panel offers selecting exactly two versions to compare. */
  onCompare?: (aId: string, bId: string) => void;
  /** When supplied, the panel offers a "save version" form. Resolves to false when
   * nothing was saved, and then the form keeps its text. */
  onSaveVersion?: (input: {
    name: string;
    message?: string;
  }) => Promise<boolean>;
  /**
   * Current auto-snapshot (#10) opt-in state, shown by the toggle's checked box.
   * Optional — when omitted the toggle reads as off.
   */
  autoSnapshotEnabled?: boolean;
  /**
   * When supplied, the panel renders the opt-in auto-snapshot toggle (a mutating
   * affordance — the host omits this for viewers). Receives the next enabled
   * value; the host persists and drives the cadence.
   */
  onToggleAutoSnapshot?: (enabled: boolean) => void;
  /** Changes whenever a version may have been saved elsewhere: list it, and keep
   * everything the person was typing, filtering or selecting. */
  refresh?: number;
}

interface LoadedVersions {
  items: VersionMetadata[];
  nextCursor: VersionCursor | null;
}

/**
 * The loaded timeline with its newest page read again. Older pages already loaded
 * stay, unless so many versions are new that the page no longer reaches them. Pure.
 */
export function withLatestPage(
  loaded: LoadedVersions | null,
  page: LoadedVersions,
): LoadedVersions {
  const last = page.items.at(-1)?.id;
  const reached =
    loaded?.items.findIndex((version) => version.id === last) ?? -1;
  const older = reached < 0 ? [] : loaded!.items.slice(reached + 1);
  return older.length === 0
    ? page
    : { items: [...page.items, ...older], nextCursor: loaded!.nextCursor };
}

/**
 * Display order for the timeline: newest-first. `listVersions` returns insertion
 * order (oldest → newest); a history timeline reads most-recent-at-top, so we
 * reverse a copy. Pure — covered by tests.
 */
export function orderVersions<T extends Version>(versions: readonly T[]): T[] {
  return [...versions].reverse();
}

/**
 * Comparison is possible only when EXACTLY two versions are selected. Pure —
 * covered by tests.
 */
export function canCompare(selected: readonly string[]): boolean {
  return selected.length === 2;
}

/**
 * Which timeline view to render. A FAILED load is distinct from an empty-but-
 * loaded list — without this an IndexedDB-blocked/quota/corrupt rejection would
 * masquerade as "No saved versions yet" and tell the user their safety-net history
 * is empty when it actually failed. Pure — covered by tests.
 */
export function historyView(
  loading: boolean,
  error: boolean,
  count: number,
): "loading" | "error" | "empty" | "list" {
  if (loading) return "loading";
  if (error) return "error";
  return count === 0 ? "empty" : "list";
}

const NO_VERSIONS: VersionMetadata[] = [];

function filterVersions(
  versions: VersionMetadata[],
  query: string,
  withMessage: boolean,
) {
  const match = query.trim().toLowerCase();
  return versions.filter(
    (version) =>
      (!withMessage || !!version.message?.trim()) &&
      (!match ||
        [version.name, version.message, ...(version.contributors ?? [])].some(
          (value) => value?.toLowerCase().includes(match),
        )),
  );
}

function SavedAt({ time }: { time: number | undefined }) {
  const date = new Date(time ?? NaN);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time className="history-version-time" dateTime={date.toISOString()}>
      {date.toLocaleString(uiLocale, {
        dateStyle: "medium",
        timeStyle: "short",
      })}
    </time>
  );
}

export function HistoryPanel({
  store,
  projectId,
  onRestore,
  canRestore = true,
  onCompare,
  onSaveVersion,
  autoSnapshotEnabled,
  onToggleAutoSnapshot,
  refresh = 0,
}: HistoryPanelProps) {
  const [query, setQuery] = useState("");
  const [withMessage, setWithMessage] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<LoadedVersions | null>(null);
  const versions = loaded?.items ?? NO_VERSIONS;
  const nextCursor = loaded?.nextCursor ?? null;
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreInstructions, setRestoreInstructions] = useState(false);
  const [restoreWorkbench, setRestoreWorkbench] = useState(false);

  useEffect(() => {
    let alive = true;
    setError(false);
    const request = store.listVersionPage
      ? store.listVersionPage(projectId, { direction: "prev", limit: 50 })
      : (store.listVersionMetadata
          ? store.listVersionMetadata(projectId)
          : store.listVersions(projectId)
        ).then((list: VersionMetadata[]) => ({
          items: orderVersions(list),
          nextCursor: null,
        }));
    void request
      .then((page) => {
        if (alive) setLoaded((previous) => withLatestPage(previous, page));
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [store, projectId, attempt, refresh]);
  const loading = loaded === null && !error;

  const loadMore = async () => {
    if (!store.listVersionPage || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const page = await store.listVersionPage(projectId, {
        direction: "prev",
        after: nextCursor,
        limit: 50,
      });
      setLoaded((previous) =>
        previous?.nextCursor === nextCursor
          ? {
              items: [...previous.items, ...page.items],
              nextCursor: page.nextCursor,
            }
          : previous,
      );
    } catch {
      setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const toggleSelected = useCallback((id: string) => {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1] as string, id]; // keep the most recent two
      return [...prev, id];
    });
  }, []);

  const compareReady = useMemo(() => canCompare(selected), [selected]);

  const visible = useMemo(
    () => filterVersions(versions, query, withMessage),
    [versions, query, withMessage],
  );
  const pair = versions.filter((v) => selected.includes(v.id)).reverse();

  const handleCompare = useCallback(() => {
    if (!onCompare || !canCompare(selected)) return;
    onCompare(selected[0] as string, selected[1] as string);
  }, [onCompare, selected]);

  const handleSave = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!onSaveVersion || saving) return;
      const cleanName = name.trim();
      if (cleanName.length === 0) return;
      const cleanMessage = message.trim();
      // exactOptionalPropertyTypes is ON: only include `message` when non-empty.
      setSaving(true);
      try {
        const saved = await onSaveVersion({
          name: cleanName,
          ...(cleanMessage.length > 0 ? { message: cleanMessage } : {}),
        });
        if (!saved) return;
        setName("");
        setMessage("");
      } finally {
        setSaving(false);
      }
    },
    [onSaveVersion, name, message, saving],
  );

  const handleRestore = async (versionId: string) => {
    if (restoringId !== null) return;
    setRestoringId(versionId);
    try {
      await onRestore(versionId, {
        instructions: restoreInstructions,
        workbench: restoreWorkbench,
      });
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <section
      className="history-panel"
      data-testid="history-panel"
      aria-label="Version history"
    >
      <header className="history-header">
        <span className="history-title">History</span>
      </header>

      <p>
        New versions include text, figures, fonts and project settings. Restore
        replaces the saved manuscript and file list; a complete pre-restore
        checkpoint provides Undo. Agent instructions and workbench settings
        change only when selected below.
      </p>
      {!canRestore && (
        <p id="history-restore-reason" data-testid="restore-unavailable">
          {ui(
            "You can view and compare versions here. Only people who can edit this project can restore one.",
          )}
        </p>
      )}
      <label>
        <input
          type="checkbox"
          data-testid="restore-version-instructions"
          checked={restoreInstructions}
          onChange={(event) => setRestoreInstructions(event.target.checked)}
        />
        Restore saved agent instructions
      </label>
      <label>
        <input
          type="checkbox"
          data-testid="restore-version-workbench"
          checked={restoreWorkbench}
          onChange={(event) => setRestoreWorkbench(event.target.checked)}
        />
        Restore saved workbench settings
      </label>
      {onSaveVersion && (
        <form
          className="history-save"
          data-testid="save-version-form"
          aria-busy={saving}
          onSubmit={(event) => void handleSave(event)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.requestSubmit();
            }
          }}
        >
          <input
            className="history-save-name"
            ref={nameInput}
            required
            data-testid="save-version-name"
            type="text"
            readOnly={saving}
            value={name}
            placeholder="Version name"
            aria-label="Version name"
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="history-save-message"
            data-testid="save-version-message"
            type="text"
            readOnly={saving}
            value={message}
            placeholder="Message (optional)"
            aria-label="Version message"
            onChange={(e) => setMessage(e.target.value)}
          />
          {(name || message) && (
            <div className="history-tools">
              <small>
                {!name.trim() ? "Add a name to save" : "Ctrl/⌘ + Enter to save"}
                {message &&
                  ` · ${Array.from(message.trim()).length} characters in message`}
              </small>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setName("");
                  setMessage("");
                  nameInput.current?.focus();
                }}
              >
                Clear draft
              </button>
            </div>
          )}
          <button
            className="history-save-submit"
            data-testid="save-version"
            type="submit"
            disabled={saving || name.trim().length === 0}
          >
            {saving ? ui("Saving…") : "Save version"}
          </button>
        </form>
      )}

      {onToggleAutoSnapshot && (
        <label
          className="history-auto-snapshot"
          data-testid="auto-snapshot-row"
        >
          <input
            type="checkbox"
            data-testid="auto-snapshot-toggle"
            checked={autoSnapshotEnabled === true}
            onChange={(e) => onToggleAutoSnapshot(e.target.checked)}
          />
          <span className="history-auto-snapshot-label">
            Auto-snapshot periodically
          </span>
        </label>
      )}

      {!loading && !error && versions.length > 0 && (
        <div className="history-tools">
          <input
            type="search"
            ref={search}
            value={query}
            aria-label="Search loaded versions"
            placeholder="Name, message or contributor"
            onChange={(event) => setQuery(event.target.value)}
          />
          <label>
            <input
              type="checkbox"
              checked={withMessage}
              onChange={(event) => setWithMessage(event.target.checked)}
            />
            With messages
          </label>
          {(query || withMessage) && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setWithMessage(false);
                search.current?.focus();
              }}
            >
              Reset filters
            </button>
          )}
          <small role="status">
            {visible.length === 0 ? "No matches" : visible.length} of{" "}
            {versions.length} loaded
            {nextCursor && " · Load older versions to search further"}
          </small>
        </div>
      )}
      {onCompare && (
        <div className="history-compare-bar" data-testid="history-compare-bar">
          <span className="history-compare-hint" role="status">
            {compareReady
              ? "Two versions selected"
              : `Select two versions to compare (${selected.length}/2)`}
            {pair.length > 0 && (
              <span className="history-pair">
                {pair.map((v) => v.name).join(" → ")}
                {compareReady &&
                  " (older → newer). Selecting another replaces your first pick."}
              </span>
            )}
          </span>
          {pair.length > 0 && (
            <button
              type="button"
              className="history-compare"
              onClick={() => setSelected([])}
            >
              Clear selection
            </button>
          )}
          <button
            className="history-compare"
            data-testid="compare-versions"
            type="button"
            disabled={!compareReady}
            onClick={handleCompare}
          >
            Compare
          </button>
        </div>
      )}

      {historyView(loading, error, versions.length) === "loading" ? (
        <div className="history-loading" data-testid="history-loading">
          Loading history…
        </div>
      ) : historyView(loading, error, versions.length) === "error" ? (
        <div className="history-error" data-testid="history-error" role="alert">
          Couldn't load version history.{" "}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : historyView(loading, error, versions.length) === "empty" ? (
        <div className="history-empty" data-testid="history-empty">
          No saved versions yet.
        </div>
      ) : (
        <ol className="history-list" data-testid="history-list">
          {visible.map((version) => {
            const isSelected = selected.includes(version.id);
            return (
              <li
                key={version.id}
                className="history-version"
                data-testid="history-version"
                data-version-id={version.id}
                data-selected={isSelected ? "true" : undefined}
              >
                <div className="history-version-main">
                  <span className="history-version-name">{version.name}</span>
                  <SavedAt time={version.createdAt} />
                  {version === versions[0] && <small>Latest version</small>}
                  {version.message != null && version.message.length > 0 && (
                    <span className="history-version-message">
                      {version.message}
                    </span>
                  )}
                  {/* Author-attributed versioning (#11): who contributed to this
                      snapshot. Older/empty versions lack the field → render nothing. */}
                  {version.contributors != null &&
                    version.contributors.length > 0 && (
                      <span
                        className="history-version-contributors"
                        data-testid="version-contributors"
                      >
                        by {version.contributors.join(", ")}
                      </span>
                    )}
                </div>
                <div className="history-version-actions">
                  {onCompare && (
                    <label className="history-version-select">
                      <input
                        type="checkbox"
                        data-testid="select-version"
                        checked={isSelected}
                        aria-label={`Select ${version.name} to compare`}
                        onChange={() => toggleSelected(version.id)}
                      />
                      {isSelected && compareReady
                        ? version === pair[0]
                          ? "Older"
                          : "Newer"
                        : "Compare"}
                    </label>
                  )}
                  <button
                    className="history-version-restore"
                    data-testid="restore-version"
                    type="button"
                    aria-label={`${restoringId === version.id ? ui("Restoring…") : "Restore"} ${version.name}${restoreInstructions ? ", including agent instructions" : ""}${restoreWorkbench ? ", including workbench settings" : ""}`}
                    disabled={
                      !canRestore ||
                      (restoringId !== null && restoringId !== version.id)
                    }
                    // Keeps the focus here while this version is restored.
                    aria-disabled={restoringId === version.id || undefined}
                    aria-describedby={
                      canRestore ? undefined : "history-restore-reason"
                    }
                    onClick={() => void handleRestore(version.id)}
                  >
                    {restoringId === version.id ? ui("Restoring…") : (
                      <>
                        Restore
                        {(restoreInstructions || restoreWorkbench) &&
                          " + settings"}
                      </>
                    )}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {nextCursor && (
        <button
          type="button"
          data-testid="history-load-more"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? "Loading…" : "Load older versions"}
        </button>
      )}
      {moreError && (
        <p role="alert">Couldn't load older versions. Try again.</p>
      )}
    </section>
  );
}
