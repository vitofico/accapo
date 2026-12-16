import { useEffect, useMemo, useRef, useState } from "react";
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
  const [estimate, setEstimate] = useState("");
  const selected = useMemo(
    () => picked ? selectedProjects(view, picked) : view,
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
    if (!enabled) return;
    const controller = new AbortController();
    setEstimate("Counting saved passages…");
    // Let rapid filter changes settle before opening local documents.
    const timer = window.setTimeout(() => {
      void estimatePassages(selected, controller.signal).then(({ count, incomplete }) => {
        if (!controller.signal.aborted)
          setEstimate(`About ${count} ${count === 1 ? "passage" : "passages"}.` +
            (incomplete ? " Some projects could not be counted." : ""));
      }).catch(() => {
        if (!controller.signal.aborted) setEstimate("Passage count unavailable.");
      });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      pending.current?.abort();
    };
  }, [enabled, selected]);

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
    if (!enabled || !query.trim() || !selected.length || pending.current) return;
    if (!semanticSearchEnabled(accountId, enabled)) {
      setEnabled(false);
      dismiss();
      setQuery("");
      engine.clear();
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setState({ kind: "pending" });
    try {
      const projects = await getProjects(request.signal);
      request.signal.throwIfAborted();
      const result = await engine.search(
        query,
        selectedProjects(projects, new Set(selected.map(project => project.id))),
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

  return (
    <section className="library-semantic" aria-label="Search by meaning">
      <label>
        <input
          type="checkbox"
          checked={enabled}
          aria-describedby="semantic-search-data"
          onChange={(event) => {
            const next = event.target.checked;
            saveSemanticSearchPreference(accountId, next);
            setEnabled(next);
            if (!next) {
              dismiss();
              setQuery("");
              engine.clear();
            }
          }}
        />{" "}
        Search by meaning
      </label>
      <p className="library-semantic-hint" id="semantic-search-data">
        Searches personal projects you’ve created or edited while signed in that
        are saved in this browser. Each search sends your query and document
        passages to the server running Svincolo’s local embedding model. This
        browser ranks the results. Device-only projects are excluded.
      </p>
      {enabled && (
        <>
          <details>
            <summary>
              {picked ? "Selected projects" : "Current library view"} ({selected.length}) · {estimate}
            </summary>
            <p className="library-semantic-hint">
              Counts use local copies. Before sending, Accapo checks again
              and excludes projects marked device-only on your account.
            </p>
            <button type="button" className="library-action" onClick={() => choose(null)}>Use current view</button>{" "}
            <button type="button" className="library-action" onClick={() => choose(new Set())}>Clear selection</button>
            <div style={{ maxHeight: "14rem", overflow: "auto" }}>
              {view.map(project => (
                <label key={project.id} style={{ display: "block", overflowWrap: "anywhere" }}>
                  <input type="checkbox" data-project-id={project.id}
                    checked={picked === null || picked.has(project.id)}
                    onChange={event => {
                      const next = new Set(picked ?? view.map(item => item.id));
                      if (event.currentTarget.checked) next.add(project.id);
                      else next.delete(project.id);
                      choose(next);
                    }} />{" "}
                  {project.name}
                </label>
              ))}
            </div>
          </details>
          <form
            className="library-semantic-form"
            onSubmit={(event) => {
              event.preventDefault();
              void search();
            }}
          >
            <label className="library-search-wrap">
              <input
                className="library-search"
                type="search"
                aria-label="Describe a passage"
                placeholder="Describe a passage"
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
              className="library-action"
              disabled={!selected.length || !query.trim() || state.kind === "pending"}
            >
              Search passages
            </button>
          </form>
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
                {state.result.searchedProjects === 1 ? "project" : "projects"}.
                {state.result.incomplete &&
                  " Some saved projects could not be read."}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
