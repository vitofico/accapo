import type { ImportLibraryResult } from "./citation-library.js";

/** Provider-neutral, human-triggered bibliography review. Networking stays outside. */
export function LibraryImportReview({
  source,
  rows,
  truncated,
  added,
  onAdd,
  onAddAll,
  match,
}: {
  source: "zotero" | "mendeley";
  rows: ImportLibraryResult;
  truncated: boolean;
  added: ReadonlySet<string>;
  onAdd: (key: string) => void;
  onAddAll: () => void;
  match?: (row:ImportLibraryResult["entries"][number]) => string;
}) {
  const prefix = `citation-${source}`;
  const label = source === "zotero" ? "Zotero" : "Mendeley";
  return (
    <>
      <p className="authoring-status" data-testid={`${prefix}-summary`}>
        {rows.parsedCount === 0
          ? `No references in this ${label} library.`
          : `Pulled ${rows.parsedCount} reference${rows.parsedCount === 1 ? "" : "s"}${rows.duplicateCount ? ` — ${rows.duplicateCount} citation key conflicts` : ""}.`}
      </p>
      {truncated && (
        <p
          className="authoring-status citation-truncated"
          data-testid={`${prefix}-truncated`}
        >
          This library is large — only the first part was pulled. Some
          references may be missing.
        </p>
      )}
      {rows.entries.length > 0 && (
        <>
          <div className="authoring-actions">
            <button
              type="button"
              className="authoring-primary"
              data-testid={`${prefix}-add-all`}
              disabled={rows.entries.every((entry) => added.has(entry.key))}
              onClick={onAddAll}
            >
              Add all to bibliography
            </button>
          </div>
          <ul className="citation-list" data-testid={`${prefix}-list`}>
            {rows.entries.map((row) => (
              <li
                key={row.key}
                className="citation-list-item"
                data-testid={`${prefix}-row-${row.key}`}
              >
                <div className="citation-list-meta">
                  <span className="citation-list-title">
                    {row.entry.title ?? "(untitled)"}
                  </span>
                  <span className="citation-list-sub">
                    {row.entry.author?.[0] ?? "Unknown author"}
                    {row.entry.year ? ` · ${row.entry.year}` : ""} ·{" "}
                    <code>{row.key}</code>
                    {(row.duplicate || match?.(row)) && (
                      <span
                        className="citation-dup-badge"
                        data-testid={`${prefix}-dup-${row.key}`}
                      >
                        {match?.(row) || "Key conflict · new key assigned"}
                      </span>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  className="authoring-secondary"
                  data-testid={`${prefix}-add-${row.key}`}
                  disabled={added.has(row.key)}
                  onClick={() => onAdd(row.key)}
                >
                  {added.has(row.key) ? "Added" : "Add"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
