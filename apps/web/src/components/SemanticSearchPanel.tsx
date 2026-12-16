import { useEffect, useMemo, useRef, useState } from "react";
import { ui } from "../ui-locale.js";
import type { Project } from "@galley/shared";
import { projectPassageHref } from "../project-passage-link.js";
import {
  createSemanticProjectSearch,
  estimatePassages,
  selectedProjects,
  MAX_SEMANTIC_QUERY_CHARS,
  saveSemanticSearchPreference,
  semanticSearchEnabled,
  type SemanticSearchProgress,
  type SemanticSearchResult,
} from "../semantic-project-search.js";

type SearchState =
  | { kind: "idle" }
  | { kind: "pending"; progress?: SemanticSearchProgress }
  | { kind: "failed"; message: string }
  | { kind: "complete"; result: SemanticSearchResult };

export function SemanticSearchPanel({
  accountId,
  view,
  getProjects,
}: {
  accountId: string;
  view: readonly Project[];
  getProjects: (signal: AbortSignal) => Promise<Project[]>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const scope = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(() =>
    semanticSearchEnabled(accountId),
  );
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ kind: "idle" });
  const engine = useMemo(
    () => createSemanticProjectSearch(accountId),
    [accountId],
  );
  const pending = useRef<AbortController | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [estimate, setEstimate] = useState("Counting saved passages…");
  const selected = useMemo(
    () => (picked ? selectedProjects(view, picked) : view),
    [view, picked],
  );

  function dismiss() {
    pending.current?.abort();
    pending.current = null;
    setState({ kind: "idle" });
  }

  function choose(ids: Set<string> | null) {
    dismiss();
    setPicked(ids);
  }

  useEffect(() => {
    dismiss();
    if (!open || !enabled) return;
    const controller = new AbortController();
    setEstimate("Counting saved passages…");
    // Let rapid filter changes settle before opening local documents.
    const timer = window.setTimeout(() => {
      void estimatePassages(selected, controller.signal)
        .then(({ count, incomplete }) => {
          if (!controller.signal.aborted)
            setEstimate(
              `About ${count} ${count === 1 ? "passage" : "passages"}.` +
                (incomplete ? " Some projects could not be counted." : ""),
            );
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setEstimate("Passage count unavailable.");
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      pending.current?.abort();
    };
  }, [open, enabled, selected]);

  useEffect(() => {
    if (open && enabled) input.current?.focus();
  }, [open, enabled]);

  useEffect(
    () => () => {
      pending.current?.abort();
      engine.clear();
    },
    [engine],
  );

  useEffect(() => {
    const refreshConsent = () => {
      const current = semanticSearchEnabled(accountId, enabled);
      if (current === enabled) return;
      setEnabled(current);
      if (!current) {
        dismiss();
        setQuery("");
        engine.clear();
      }
    };
    window.addEventListener("storage", refreshConsent);
    return () => window.removeEventListener("storage", refreshConsent);
  }, [accountId, enabled, engine]);

  async function search() {
    if (!enabled || !query.trim() || !selected.length || pending.current)
      return;
    if (!semanticSearchEnabled(accountId, enabled)) {
      setEnabled(false);
      dismiss();
      setQuery("");
      engine.clear();
      return;
    }
    if (scope.current) scope.current.open = false;
    const request = new AbortController();
    pending.current = request;
    setState({ kind: "pending" });
    try {
      const projects = await getProjects(request.signal);
      request.signal.throwIfAborted();
      const result = await engine.search(
        query,
        selectedProjects(
          projects,
          new Set(selected.map((project) => project.id)),
        ),
        request.signal,
        (progress) => {
          if (!request.signal.aborted) setState({ kind: "pending", progress });
        },
      );
      if (!request.signal.aborted) setState({ kind: "complete", result });
    } catch (error) {
      if (!request.signal.aborted) {
        setState({
          kind: "failed",
          message:
            error instanceof Error
              ? error.message
              : "Could not search these projects. Try again.",
        });
      }
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  function setConsent(next: boolean) {
    saveSemanticSearchPreference(accountId, next);
    setEnabled(next);
    if (!next) {
      dismiss();
      setQuery("");
      engine.clear();
    }
  }

  return (
    <>
      <button
        type="button"
        className="library-action library-passages"
        aria-haspopup="dialog"
        title={ui("Search by meaning")}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M10 5Q6 2 1.5 4v12Q6 14 10 17q4-3 8.5-1V4Q14 2 10 5v12" />
        </svg>
        {ui("Passages")}
      </button>
      <dialog
        ref={dialog}
        className="library-semantic"
        aria-labelledby="passage-heading"
        onClose={() => {
          dismiss();
          setOpen(false);
          setEstimate("Counting saved passages…");
        }}
      >
        <header className="library-semantic-results-bar">
          <h2 id="passage-heading">{ui("Search by meaning")}</h2>
          <button
            type="button"
            className="passage-close"
            aria-label="Close passage search"
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        </header>
        {open &&
          (!enabled ? (
            <>
              <p>Find a passage even if you don’t remember the exact words.</p>
              <p className="library-semantic-hint">
                Search covers personal projects you created or edited while
                signed in and saved in this browser. You can choose which
                projects to include.
              </p>
              <p className="library-semantic-hint" id="semantic-search-data">
                Each search sends your query and saved passages to Svincolo’s
                embedding server. Your browser ranks the results. Device-only
                projects are excluded.
              </p>
              <div className="passage-consent">
                <small>Remembered in this browser for your account.</small>
                <button
                  type="button"
                  className="library-action library-action-primary"
                  aria-describedby="semantic-search-data"
                  onClick={() => setConsent(true)}
                >
                  Enable passage search
                </button>
              </div>
            </>
          ) : (
            <>
              <form
                className="library-semantic-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void search();
                }}
              >
                <label className="library-search-wrap">
                  <input
                    ref={input}
                    className="library-search"
                    type="search"
                    aria-label="Describe a passage"
                    placeholder="Describe a passage…"
                    maxLength={MAX_SEMANTIC_QUERY_CHARS}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      dismiss();
                    }}
                  />
                </label>
                <button
                  type="submit"
                  className="library-action library-action-primary"
                  aria-label="Search passages"
                  aria-describedby="passage-disclosure"
                  disabled={
                    !selected.length ||
                    !query.trim() ||
                    state.kind === "pending"
                  }
                >
                  Search
                </button>
              </form>
              {view.length ? (
                <details className="passage-scope" ref={scope}>
                  <summary>
                    <span>
                      {selected.length}{" "}
                      {selected.length === 1 ? "project" : "projects"} ·{" "}
                      {estimate}
                    </span>
                    <strong>Choose projects</strong>
                  </summary>
                  <p className="library-semantic-hint">
                    Counts use local copies in the current view. Accapo checks
                    device-only settings again before sending.
                  </p>
                  <div className="passage-actions">
                    <button type="button" onClick={() => choose(null)}>
                      Use current view
                    </button>
                    <button type="button" onClick={() => choose(new Set())}>
                      Clear selection
                    </button>
                  </div>
                  <div className="passage-projects">
                    {view.map((project) => (
                      <label key={project.id}>
                        <input
                          type="checkbox"
                          data-project-id={project.id}
                          checked={picked === null || picked.has(project.id)}
                          onChange={(event) => {
                            const next = new Set(
                              picked ?? view.map((item) => item.id),
                            );
                            if (event.currentTarget.checked)
                              next.add(project.id);
                            else next.delete(project.id);
                            choose(next);
                          }}
                        />
                        <bdi>{project.name}</bdi>
                      </label>
                    ))}
                  </div>
                </details>
              ) : (
                <p className="library-semantic-hint">
                  No saved personal projects in this view. Try clearing your
                  project filters.
                </p>
              )}
              <footer className="passage-consent">
                <small id="passage-disclosure">
                  Search sends your query and saved passages to Svincolo.
                  Device-only projects are excluded.
                </small>
                <button
                  type="button"
                  aria-label="Turn off passage search"
                  onClick={() => setConsent(false)}
                >
                  Turn off
                </button>
              </footer>
              {state.kind === "pending" && (
                <div className="library-semantic-results-bar">
                  <p role="status" className="library-semantic-hint">
                    {state.progress
                      ? `Searching saved passages… ${state.progress.checkedProjects} of ${state.progress.totalProjects} projects checked, ${state.progress.searchedPassages} passages searched.`
                      : "Finding projects to search…"}
                  </p>
                  <button
                    type="button"
                    className="library-action"
                    onClick={dismiss}
                  >
                    Cancel search
                  </button>
                </div>
              )}
              {state.kind === "failed" && <p role="alert">{state.message}</p>}
              {state.kind === "complete" && (
                <div className="library-semantic-results">
                  <div className="library-semantic-results-bar">
                    <h2>Passage matches</h2>
                    <button
                      type="button"
                      className="library-action"
                      onClick={dismiss}
                    >
                      Clear results
                    </button>
                  </div>
                  {state.result.passages.length ? (
                    <ul>
                      {state.result.passages.map((passage) => (
                        <li
                          key={JSON.stringify([
                            passage.projectId,
                            passage.path,
                            passage.offset,
                          ])}
                        >
                          <a
                            href={projectPassageHref(
                              passage.projectId,
                              passage.path,
                              passage.offset,
                            )}
                          >
                            {passage.projectName} ·{" "}
                            {passage.path.replace(/^\//, "")}
                          </a>
                          <p>
                            {passage.text.length > 240
                              ? passage.text.slice(0, 240).trimEnd() + "…"
                              : passage.text}
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No searchable passages in these projects.</p>
                  )}
                  <p role="status" className="library-semantic-hint">
                    Searched {state.result.searchedProjects}{" "}
                    {state.result.searchedProjects === 1
                      ? "project"
                      : "projects"}
                    .
                    {state.result.incomplete &&
                      " Some saved projects could not be read."}
                  </p>
                </div>
              )}
            </>
          ))}
      </dialog>
    </>
  );
}
