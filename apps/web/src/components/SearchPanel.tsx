import type { ReplaceUndo } from "../replace-undo.js";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { flushSync } from "react-dom";
import { searchProjectFiles, splitSnippet, type SearchInputFile } from "../project-search.js";
import {
  planSearchResults,
  matchKey,
  type FileReplacePlan,
  replaceAllLabel,
  type ReplaceChange,
} from "../project-replace.js";
import "./search-panel.css";
import "./navigation-tools.css";

/** What the writer typed and chose. It outlives the panel, which unmounts on close. */
export interface SearchDraft {
  query: string;
  replacement: string;
  replacing: boolean;
  wholeWord: boolean;
  caseSensitive: boolean;
  pathContains: string;
  extension: string;
}

export const EMPTY_SEARCH: SearchDraft = {
  query: "",
  replacement: "",
  replacing: false,
  wholeWord: false,
  caseSensitive: false,
  pathContains: "",
  extension: "",
};

/**
 * In-document full-text search panel (Tier E #2 — "find in files"), now with
 * replace / replace-all (feature #4).
 *
 * PRESENTATIONAL + CONTROLLED: it owns only its query/replacement drafts (kept in
 * the host's `memory` while the panel is closed) and the conflict notice. The actual jump is a
 * CALLBACK (`onJump`) the host wires to set the active file and move the
 * editor cursor, and a replace is a CALLBACK (`onReplace`) handing the host
 * each affected file's expected base + full next text — the host applies them
 * via `applyReplaceChanges` (one author-tagged Y.Doc transaction with an
 * ALL-OR-NOTHING base check) and returns whether they landed. This panel never
 * touches file content or the editor view. The matching itself is delegated to
 * the PURE `searchProjectFiles` helper and the replace planning to the PURE
 * `planReplacements`/`planSingleReplacement` (both unit-tested separately,
 * sharing the exact same match semantics — what search shows is exactly what
 * replace changes); this component just renders.
 *
 * CONFLICT SAFETY: every change ships `beforeText` (the text the plan was
 * computed from). If the host reports the transaction aborted — a concurrent
 * local or remote edit landed between this render and the click — the panel
 * shows a "files changed — search again" notice and NOTHING was applied; a
 * stale plan can never clobber a collaborator's edit.
 *
 * The host retains the undo anchors across panel closes and checks them
 * again before applying a reversal.
 *
 * The host hands it the SAME live file set the file tree shows (the reserved
 * `.galley/*` namespace is already excluded upstream), so search covers exactly
 * the visible documents. A read-only viewer (`canMutate === false`) sees the
 * replace affordances disabled with a tooltip; per-result Replace buttons are
 * not rendered at all.
 *
 * The parent starts a search via the imperative `start()` handle (used when the
 * dock opens), mirroring the way other docked surfaces grab focus.
 */
export interface SearchPanelProps {
  /** The host's copy of the draft. A ref, so typing here does not render the workspace. */
  memory: MutableRefObject<SearchDraft>;
  /** The live files to search: {fileId, path, text}, file-tree order. */
  files: readonly SearchInputFile[];
  /** Jump to a match: the host switches the active file then moves the cursor. */
  onJump: (target: { fileId: string; from: number }) => void;
  /** False for a read-only viewer: every replace affordance is inert. */
  canMutate: boolean;
  undo: ReplaceUndo | null;
  onUndo: (changes: readonly ReplaceChange[]) => boolean;
  onReplace: (
    files: readonly FileReplacePlan[],
    replacement: string,
    bulk: boolean,
  ) => Promise<boolean>;
}

export interface SearchPanelHandle {
  /** Focus the search field, or the replacement field, with its text selected. */
  start: (options: { query?: string; replace: boolean }) => void;
}

const READ_ONLY_TIP = "Read-only — a viewer can't replace";

export const SearchPanel = forwardRef<SearchPanelHandle, SearchPanelProps>(
  function SearchPanel(
    { memory, files, onJump, canMutate, onReplace, undo, onUndo },
    ref,
  ) {
    const [draft, setDraft] = useState(memory.current);
    const { query, replacement, replacing, wholeWord, caseSensitive, pathContains, extension } = draft;
    const change = (next: Partial<SearchDraft>) => setDraft((current) => ({ ...current, ...next }));
    useEffect(() => { memory.current = draft; }, [memory, draft]);
    const [busy, setBusy] = useState(false);
    // True after the host ABORTED a replace/undo (a concurrent edit beat the
    // click). Cleared on the next edit of either input or a successful apply.
    const [conflict, setConflict] = useState(false);
    const inputRef = useRef<HTMLInputElement | null>(null);

    const replacementRef = useRef<HTMLInputElement | null>(null);

    useImperativeHandle(ref, () => ({
      start: ({ query, replace }) => {
        // Render first: the text must be in place, and the row open, to be selected.
        flushSync(() => {
          setConflict(false);
          change({ ...(query !== undefined && { query }), ...(replace && { replacing: true }) });
        });
        const field = replace ? replacementRef.current : inputRef.current;
        field?.focus();
        field?.select();
      },
    }));

    // Recompute only when the query or the live file set changes. The helper is
    // pure and cheap (literal indexOf), so this stays snappy as you type.
    const result = useMemo(
      () =>
        searchProjectFiles(files, query, {
          wholeWord,
          caseSensitive,
          pathContains,
          extension,
        }),
      [files, query, wholeWord, caseSensitive, pathContains, extension],
    );
    const hasQuery = query.trim().length > 0;
    // Exclusions belong only to the exact result set the writer inspected.
    const [selection, setSelection] = useState<{
      result: typeof result;
      excluded: Set<string>;
    } | null>(null);
    const excluded =
      selection?.result === result ? selection.excluded : undefined;
    const plan = useMemo(
      () => planSearchResults(files, result, replacement, excluded),
      [files, result, replacement, excluded],
    );
    // Folding changes no replacement, so unlike exclusions it outlives an edit.
    const search = JSON.stringify([query, wholeWord, caseSensitive, pathContains, extension]);
    const [folds, setFolds] = useState<{ search: string; ids: Set<string> } | null>(null);
    const folded = new Set(
      folds?.search === search
        ? result.files.map((file) => file.fileId).filter((id) => folds.ids.has(id))
        : [],
    );
    const filters = [wholeWord, caseSensitive, pathContains.trim(), extension.trim()].filter(Boolean).length;
    const resetScope = () => {
      change({ wholeWord: false, caseSensitive: false, pathContains: "", extension: "" });
      inputRef.current?.focus();
    };
    const identical = plan.files.length > 0 && plan.files.every(file => file.prevText === file.nextText);
    const moveFocus = (direction: number, current?: HTMLButtonElement) => {
      const buttons = Array.from(inputRef.current?.closest(".search-panel")?.querySelectorAll<HTMLButtonElement>(".search-result") ?? []);
      if (!buttons.length) return;
      const start = current ? buttons.indexOf(current) : direction === 1 ? -1 : 0;
      buttons[(start + direction + buttons.length) % buttons.length]?.focus();
    };
    const undoValid = useMemo(() => !!undo?.resolve(), [undo, files]);
    const replace = async (plans: FileReplacePlan[], bulk: boolean) => {
      if (!canMutate || busy || !plans.length) return;
      setBusy(true);
      try {
        setConflict(!(await onReplace(plans, replacement, bulk)));
      } finally {
        setBusy(false);
      }
    };
    const onUndoReplace = () => {
      if (!canMutate || busy || !undo) return;
      const changes = undo.resolve();
      setConflict(!changes || !onUndo(changes));
    };
    const onReplaceOne = (fileId: string, from: number) => {
      const file = plan.files.find((f) => f.fileId === fileId);
      const span = file?.spans.find((m) => m.from === from);
      if (!file || !span) return;
      void replace(
        [
          {
            ...file,
            spans: [span],
            nextText:
              file.prevText.slice(0, from) +
              replacement +
              file.prevText.slice(span.to),
          },
        ],
        false,
      );
    };

    return (
      <section
        className="search-panel"
        data-testid="search-panel"
        aria-label="Search in files"
      >
        <header className="search-header">
          <span className="search-title">Find in files</span>
          {query && <button type="button" className="nav-action" onClick={() => {
            change({ query: "" });
            setConflict(false);
            inputRef.current?.focus();
          }}>Clear search</button>}
        </header>

        <input
          ref={inputRef}
          className="search-input"
          data-testid="search-input"
          type="search"
          value={query}
          placeholder="Search the open project…"
          aria-label="Search the open project"
          autoFocus
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
            if (event.key === "Enter" && result.files.length) {
              event.preventDefault();
              const first = result.files[0]!;
              onJump({ fileId: first.fileId, from: first.matches[0]!.from });
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              moveFocus(event.key === "ArrowDown" ? 1 : -1);
            }
          }}
          onChange={(e) => {
            change({ query: e.target.value });
            setConflict(false);
          }}
        />

        <details>
          <summary>
            Search scope
            {filters > 0 && ` · ${filters} active`}
          </summary>
          <label>
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(e) => change({ caseSensitive: e.target.checked })}
            />{" "}
            Match case (A ≠ a)
          </label>
          <label>
            <input
              type="checkbox"
              checked={wholeWord}
              onChange={(e) => change({ wholeWord: e.target.checked })}
            />{" "}
            Whole words
          </label>
          <input
            className="search-input"
            aria-label="Path contains"
            placeholder="Path contains (e.g. chapters/)"
            value={pathContains}
            onChange={(e) => change({ pathContains: e.target.value })}
          />
          <input
            className="search-input"
            aria-label="File extension"
            placeholder="Extension (e.g. typ)"
            value={extension}
            onChange={(e) => change({ extension: e.target.value })}
          />
          <small>Use one extension, with or without the dot. Press Enter in search to jump, or ↑ ↓ to browse visible matches.</small>
          {filters > 0 && <button type="button" className="nav-action" onClick={resetScope}>Reset scope</button>}
        </details>
        <details open={replacing} onToggle={event=>change({ replacing: event.currentTarget.open })}>
          <summary data-testid="search-replace-toggle">Replace{canMutate ? "" : " · Read only"}</summary>
        <div className="search-replace-row">
          <input
            ref={replacementRef}
            className="search-input search-replace-input"
            data-testid="search-replace-input"
            type="text"
            value={replacement}
            placeholder="Replace with…"
            aria-label="Replace with"
            disabled={!canMutate}
            title={canMutate ? undefined : READ_ONLY_TIP}
            onChange={(e) => {
              change({ replacement: e.target.value });
              setConflict(false);
            }}
          />
          <button
            type="button"
            className="search-replace-all"
            data-testid="search-replace-all"
            disabled={busy || !canMutate || identical || plan.totalReplacements === 0}
            title={
              !canMutate
                ? READ_ONLY_TIP
                : plan.truncated
                  ? "Replaces only the matches shown (results are capped)"
                  : "Replace every match shown"
            }
            onClick={() => void replace(plan.files, true)}
          >
            {replaceAllLabel(plan, replacement)}
          </button>
        </div>

        {canMutate && plan.totalReplacements > 0 && (
          <details>
            <summary>Review replacements in {plan.files.length} files</summary>
            {plan.files.map((file) => (
              <section key={file.fileId}>
                <strong>{file.path}</strong>
                {file.spans.map(({ from, to }) => (
                  <p key={from} style={{ overflowWrap: "anywhere" }}>
                    {file.prevText.slice(Math.max(0, from - 36), from)}
                    <del>{file.prevText.slice(from, to)}</del>{" "}
                    <ins>{replacement}</ins>
                    {file.prevText.slice(to, to + 36)}
                  </p>
                ))}
              </section>
            ))}
            <small>Replace all saves a checkpoint in History first.</small>
          </details>
        )}
        </details>
        {plan.truncated && (
          <div
            className="search-replace-note"
            data-testid="search-replace-capped"
          >
            Results are capped: replacing changes only the{" "}
            {plan.totalReplacements} shown of {plan.totalMatchesAll} matches.
          </div>
        )}

        {conflict && (
          <div
            className="search-replace-conflict"
            data-testid="search-replace-conflict"
            role="alert"
          >
            The files changed before the replace could land — nothing was
            changed. Search again.
          </div>
        )}

        {undo && (
          <div className="search-replace-undo-row">
            <button
              type="button"
              className="search-replace-undo"
              data-testid="search-replace-undo"
              disabled={busy || !canMutate || !undoValid}
              title={
                undoValid
                  ? "Revert this replace"
                  : "A file changed since this replace — undo no longer applies"
              }
              onClick={onUndoReplace}
            >
              Undo replace ({undo.changeCount} change
              {undo.changeCount === 1 ? "" : "s"} across {undo.fileCount} file
              {undo.fileCount === 1 ? "" : "s"})
            </button>
            <div className="search-replace-hint">
              {undoValid
                ? "Available until you leave the project or replace again."
                : "A file changed since this replace — undo no longer applies."}
            </div>
          </div>
        )}

        {hasQuery && (
          <div role="status" className="search-count" data-testid="search-count">
            {result.totalMatches === 0
              ? "No matches"
              : `${result.totalMatches} match${result.totalMatches === 1 ? "" : "es"} in ${
                  result.files.length
                } file${result.files.length === 1 ? "" : "s"}`}
            {result.truncated && " — showing the first results"}
          </div>
        )}

        {result.files.length > 0 && <div className="nav-tools">
          {result.files.length > 1 && <button type="button" className="nav-action" onClick={() =>
            setFolds({ search, ids: folded.size ? new Set() : new Set(result.files.map(file => file.fileId)) })
          }>{folded.size ? "Expand all" : "Collapse all"}</button>}
          {replacing && canMutate && <>
            <span role="status">{plan.totalReplacements} selected{identical ? " · No text would change" : !replacement && plan.totalReplacements ? " · Empty replacement deletes selected text" : ""}</span>
            {!!excluded?.size && <button type="button" className="nav-action" onClick={() => setSelection(null)}>Include all</button>}
          </>}
        </div>}
        {hasQuery && result.files.length === 0 ? (
          <div className="search-empty" data-testid="search-empty">
            {filters ? <>No matches within this scope. <button type="button" className="nav-action" onClick={resetScope}>Search without filters</button></> : "No matches in the open project."}
          </div>
        ) : (
          <div className="search-results" data-testid="search-results">
            {result.files.map((group) => (
              <div key={group.fileId} className="search-file-group">
                <div className="nav-tools">
                  <button type="button" className="search-file-path nav-action" title={group.path}
                    aria-expanded={!folded.has(group.fileId)}
                    onClick={() => {
                      const ids = new Set(folded);
                      if (ids.has(group.fileId)) ids.delete(group.fileId);
                      else ids.add(group.fileId);
                      setFolds({ search, ids });
                    }}>
                  {folded.has(group.fileId) ? "▸" : "▾"} {group.path} ({group.matches.length})
                  {group.truncated && (
                    <span className="search-file-more"> (truncated)</span>
                  )}
                  </button>
                  {replacing && canMutate && <button type="button" className="nav-action"
                    aria-label={`${group.matches.every(m => excluded?.has(matchKey(group.fileId, m.from))) ? "Include" : "Exclude"} file ${group.path}`}
                    onClick={() => {
                      const next = new Set(excluded);
                      const include = group.matches.every(m => next.has(matchKey(group.fileId, m.from)));
                      for (const match of group.matches) {
                        const key = matchKey(group.fileId, match.from);
                        if (include) next.delete(key);
                        else next.add(key);
                      }
                      setSelection({ result, excluded: next });
                    }}>
                    {group.matches.every(m => excluded?.has(matchKey(group.fileId, m.from))) ? "Include file" : "Exclude file"}
                  </button>}
                </div>
                {!folded.has(group.fileId) && <ul className="search-match-list">
                  {group.matches.map((m, i) => {
                    const parts = splitSnippet(
                      m.snippet,
                      m.columnStart,
                      m.columnEnd,
                    );
                    return (
                      <li
                        key={`${m.line}:${m.columnStart}:${i}`}
                        className="search-match-item"
                      >
                        <button
                          type="button"
                          className="search-result"
                          data-testid="search-result"
                          data-path={group.path}
                          data-line={m.line}
                          title={`${group.path}:${m.line}`}
                          onKeyDown={event => {
                            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                            event.preventDefault();
                            moveFocus(event.key === "ArrowDown" ? 1 : -1, event.currentTarget);
                          }}
                          onClick={() =>
                            onJump({ fileId: group.fileId, from: m.from })
                          }
                        >
                          <span className="search-result-line">{m.line}</span>
                          <span className="search-result-snippet">
                            {parts.before}
                            <mark className="search-result-hit">
                              {parts.hit}
                            </mark>
                            {parts.after}
                          </span>
                        </button>
                        {replacing && canMutate && (
                          <input
                            type="checkbox"
                            aria-label={`Include ${group.path} line ${m.line} column ${m.columnStart + 1}`}
                            checked={
                              !excluded?.has(matchKey(group.fileId, m.from))
                            }
                            onChange={(e) => {
                              const next = new Set(excluded);
                              const key = matchKey(group.fileId, m.from);
                              if (e.target.checked) next.delete(key);
                              else next.add(key);
                              setSelection({ result, excluded: next });
                            }}
                          />
                        )}
                        {replacing && canMutate && (
                          <button
                            disabled={
                              busy || parts.hit === replacement ||
                              excluded?.has(matchKey(group.fileId, m.from))
                            }
                            type="button"
                            className="search-result-replace"
                            data-testid="search-replace-one"
                            data-path={group.path}
                            data-line={m.line}
                            title={`Replace this match (${group.path}:${m.line})`}
                            onClick={() => onReplaceOne(group.fileId, m.from)}
                          >
                            Replace
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>}
              </div>
            ))}
          </div>
        )}
      </section>
    );
  },
);
