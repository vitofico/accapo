import type { Criteria } from "../library-desk.js";
import { ui, uiFill } from "../ui-locale.js";
import { hostedStorageEnabled } from "../blob-session.js";
import { useLayoutEffect, useRef, type ReactNode } from "react";

const paths = {
  recent: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
  shared:
    "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20a7 6 0 0 1 14 0M16 5a3.5 3.5 0 0 1 0 6.8M18 14a6 6 0 0 1 4 6",
  trash: "M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7",
  folder:
    "M2 7a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20",
  view: "M2.5 12q9.5-14 19 0-9.5 14-19 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  storage: "M3 14 6 5h12l3 9v5H3ZM3 14h18m-4 2.5h.2",
  manage: "M4 8h4m4 0h8M4 16h8m4 0h4M8 5v6m8 2v6",
  close: "M6 6l12 12M6 18 18 6",
  collapse: "M3 4h18v16H3zM9 4v16m7-11-3 3 3 3",
  more: "M5 12h1m5.5 0h1m5.5 0h1",
  menu: "M3 5h18M3 12h18M3 19h18",
  list: "M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11",
  gallery: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  filter: "M3 7h4m4 0h10M3 17h11m4 0h3M7 5h4v4H7zM14 15h4v4h-4z",
  down: "M6 9l6 6 6-6",
  pin: "M8 3h8l-1 7 4 4v1H5v-1l4-4zM12 15v6",
  page: "M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4",
  select: "M4 4h16v16H4zM8 12l3 3 6-7",
  command:
    "M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3z",
  device: "M3 4h18v13H3zM9 21h6m-3 0v-4",
  cloud: "M7 18h10a4 4 0 1 0 0-8A6 6 0 0 0 5 9a4.6 4.6 0 0 0 2 9Z",
  check: "M4 12l5 5L20 6",
  warn: "M12 3 2 21h20L12 3ZM12 10v4m0 3v.2",
  uploading: "M12 18V4M6 10l6-6 6 6M4 19v2h16v-2",
  template: "M3 4h18v16H3zM3 9h18M10 9v11",
  import: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  plus: "M12 5v14M5 12h14",
};
export function DeskIcon({
  icon,
  filled = false,
}: {
  icon: keyof typeof paths;
  filled?: boolean;
}) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[icon]} />
    </svg>
  );
}

export function DeskDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Close before React removes the dialog, or the opener does not get focus back.
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      className="desk-dialog"
      ref={ref}
      aria-label={title}
      onCancel={close}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" aria-label={ui("Close")} onClick={close}>
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function RemoteCard({
  c,
  restoringId,
  serverCopy,
  heading: Heading,
  open,
}: {
  c: { projectId: string; name?: string };
  restoringId: string | null;
  serverCopy: boolean;
  heading: "h2" | "h3";
  open: () => void;
}) {
  return (
    <article
      className="library-card"
      data-testid="connected-project-card"
      data-project-id={c.projectId}
    >
      <div className="library-card-body">
        <span className="desk-cover">
          <DeskIcon icon="cloud" />
        </span>
        <div className="library-card-copy">
          <Heading className="library-card-name">
            {c.name ?? c.projectId}
          </Heading>
          <p className="library-card-meta">
            {ui(
              restoringId === c.projectId
                ? "Restoring…"
                : !serverCopy
                  ? "Not on this device · Open for review"
                  : hostedStorageEnabled()
                    ? "Not on this device · Open to restore"
                    : "Not on this device · Restore text only",
            )}
          </p>
        </div>
      </div>
      <button
        className="library-card-open"
        data-testid="open-connected-project"
        type="button"
        aria-label={uiFill("Open {name}", { name: c.name ?? c.projectId })}
        disabled={restoringId !== null}
        onClick={open}
      />
    </article>
  );
}

export const OWNERSHIP_LABELS: Record<Criteria["ownership"], string> = {
  any: "Everyone",
  mine: "My projects",
  shared: "Shared with me",
};
export const STORAGE_LABELS: Record<Criteria["storage"], string> = {
  any: "Anywhere",
  device: "Browser only",
  server: "Saved on server",
  remote: "Not on this device",
  attention: "Needs attention",
};
export const pastDays = (days: number) =>
  ui("Past {n} days").replace("{n}", String(days));

export function FilterChip({
  label,
  onRemove,
}: {
  label: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={ui("Remove filter: {label}").replace("{label}", () => label)}
      onClick={onRemove}
    >
      <bdi>{label}</bdi> ×
    </button>
  );
}

function labelOptions(labels: Record<string, string>) {
  return Object.entries(labels).map(([value, label]) => (
    <option key={value} value={value}>
      {ui(label)}
    </option>
  ));
}

export function LibraryFilters({
  criteria,
  setCriteria,
  filterRef,
  activeTag,
  setActiveTag,
  allTags,
  showViews,
  hasServer,
}: {
  criteria: Criteria;
  setCriteria: (value: Criteria) => void;
  filterRef: React.RefObject<HTMLDetailsElement>;
  activeTag: string | null;
  setActiveTag: (value: string | null) => void;
  allTags: string[];
  showViews: () => void;
  hasServer: boolean;
}) {
  return (
    <details ref={filterRef} className="desk-filter">
      <summary>
        <DeskIcon icon="filter" /> {ui("Filters")}
      </summary>
      <div className="desk-popup">
        <label>
          {ui("Ownership")}
          <select
            value={criteria.ownership}
            onChange={(e) =>
              setCriteria({
                ...criteria,
                ownership: e.currentTarget.value as Criteria["ownership"],
              })
            }
          >
            {labelOptions(OWNERSHIP_LABELS)}
          </select>
        </label>
        <label>
          {ui("Last edit")}
          <select
            value={criteria.days}
            onChange={(e) =>
              setCriteria({
                ...criteria,
                days: Number(e.currentTarget.value) as Criteria["days"],
              })
            }
          >
            <option value={0}>{ui("Any time")}</option>
            {[7, 30, 90].map((days) => (
              <option key={days} value={days}>
                {pastDays(days)}
              </option>
            ))}
          </select>
        </label>
        {hasServer && (
          <label>
            {ui("Storage")}
            <select
              value={criteria.storage}
              onChange={(e) =>
                setCriteria({
                  ...criteria,
                  storage: e.currentTarget.value as Criteria["storage"],
                })
              }
            >
              {labelOptions(STORAGE_LABELS)}
            </select>
          </label>
        )}
        <label>
          {ui("Tag")}
          <select
            value={activeTag ?? ""}
            onChange={(event) => setActiveTag(event.target.value || null)}
          >
            <option value="">{ui("All tags")}</option>
            {allTags.map((tag) => (
              <option key={tag}>{tag}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            if (filterRef.current) filterRef.current.open = false;
            showViews();
          }}
        >
          {ui("Save this view…")}
        </button>
      </div>
    </details>
  );
}
