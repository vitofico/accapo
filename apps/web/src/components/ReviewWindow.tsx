import { useEffect, useMemo, useState } from "react";
import {
  getPendingRunGroups,
  observePendingRuns,
  reviewWindow,
  RUN_GROUP_MAX,
  type CollabProject,
} from "@galley/collab";

/** Manual review belongs to the project, even in a browser with no transport. */
export function usePendingReview(project: CollabProject) {
  const [revision, update] = useState(0);
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    const refresh = () => update((n) => n + 1);
    const stop = observePendingRuns(project, refresh);
    refresh();
    return stop;
  }, [project]);
  const pending = useMemo(
    () => getPendingRunGroups(project, page, pages),
    [project, page, pages, revision],
  );
  const window = reviewWindow(pending.totalGroups, RUN_GROUP_MAX, page);
  useEffect(() => {
    if (window.current !== page) setPage(window.current);
    if (!pending.totalGroups && pages.size) setPages(new Map());
  }, [window.current, pending.totalGroups, page, pages]);
  return {
    ...pending,
    window,
    setPage,
    pages,
    setRecordPage: (id: string, value: number) =>
      setPages((prev) => new Map(prev).set(id, value)),
  };
}

export function ReviewWindow({
  label,
  window,
  total,
  onPage,
}: {
  label: string;
  window: ReturnType<typeof reviewWindow>;
  total: number;
  onPage: (page: number) => void;
}) {
  if (window.pages <= 1) return null;
  return (
    <nav aria-label={label} className="diff-actions">
      <button
        type="button"
        disabled={window.current + 1 >= window.pages}
        onClick={() => onPage(window.current + 1)}
      >
        Older {label}
      </button>
      <span role="status">
        {window.start + 1}–{window.end} of {total}
      </span>
      <button
        type="button"
        disabled={window.current === 0}
        onClick={() => onPage(window.current - 1)}
      >
        Newer {label}
      </button>
    </nav>
  );
}
