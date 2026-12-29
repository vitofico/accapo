import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createModelClient } from "@galley/agent";
import type { Project } from "@galley/shared";
import { MAX_PROJECT_NAME_LENGTH } from "../create-library-project.js";
import { libraryOwnerScope } from "../library-activity.js";
import {
  AssistantError,
  assertAssistantProfile,
  assistantContext,
  MAX_ASSISTANT_TEXT,
  outlineSeed,
  suggest,
  type LibrarySuggestion,
} from "../library-assistant.js";
import { modelDisplayName } from "../model-display-name.js";
import { createProjectWithBinaries } from "../import-create.js";
import { loadStoredProvider } from "../provider-storage.js";
import { navigate } from "../router.js";
import { ProviderDestination } from "./ProviderDestination.js";
import "./library-assistant.css";

interface Props {
  project: Project | null;
  userId: string;
  onClose: () => void;
  onTag: (tags: string[]) => Promise<void>;
  collections: string[];
  onCollect: (name: string) => void | Promise<void>;
}

export function LibraryAssistant({
  project,
  userId,
  onClose,
  onTag,
  collections,
  onCollect,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [scope] = useState(() => libraryOwnerScope());
  const [provider] = useState(() => {
    const config = loadStoredProvider();
    return config?.transport && typeof config.model === "string" && config.model
      ? config
      : null;
  });
  const [source, setSource] = useState<string | null>(project ? null : "");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<LibrarySuggestion | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"generating" | "saving" | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [collection, setCollection] = useState("");
  const [savedTags, setSavedTags] = useState<string[]>([]);

  // Close before React removes the dialog, or the opener does not get focus back.
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      request.current?.abort();
      node.close();
    };
  }, []);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (draft) node.querySelector<HTMLElement>("article")?.focus();
    else if (source !== null) node.querySelector("textarea")?.focus();
  }, [source, draft?.kind]);

  const id = project?.id;
  useEffect(() => {
    if (!provider || !project) return;
    let active = true;
    void assistantContext(project, userId, scope)
      .then((value) => {
        if (active) {
          setSource(value);
          setText(value);
        }
      })
      .catch((reason) => {
        if (active)
          setError(
            reason instanceof AssistantError
              ? reason.message
              : "Could not read the saved project.",
          );
      });
    return () => {
      active = false;
    };
  }, [provider, id, userId, scope]);

  function close() {
    if (busy === "saving") return;
    request.current?.abort();
    onClose();
  }

  async function run() {
    if (request.current || !provider || source === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setError("");
    setBusy(draft ? "saving" : "generating");
    try {
      const current = await assistantContext(project, userId, scope, signal);
      signal.throwIfAborted();
      if (current !== source)
        throw new AssistantError(
          "The saved text has changed. Close this dialog and reopen it to review the latest text.",
        );
      if (!draft) {
        if (JSON.stringify(loadStoredProvider()) !== JSON.stringify(provider))
          throw new AssistantError(
            "Your AI settings changed. Close and reopen this dialog to check the destination.",
          );
        const result = await suggest(
          createModelClient(provider),
          project ? "organization" : "outline",
          text,
          signal,
        );
        signal.throwIfAborted();
        if (result.kind === "organization") {
          const suggested = result.tags.filter(
            (tag) => !project?.tags?.includes(tag) && !savedTags.includes(tag),
          );
          result.tags = suggested;
          setTags(suggested);
          setCollection(
            collections.find(
              (name) => name.toLowerCase() === result.collection.toLowerCase(),
            ) ?? result.collection,
          );
        }
        setDraft(result);
      } else if (draft.kind === "outline") {
        // Persist the accepted source before publishing the registry entry.
        await createProjectWithBinaries(
          outlineSeed(draft),
          [],
          undefined,
          () => {
            signal.throwIfAborted();
            assertAssistantProfile(userId, scope);
          },
        );
      } else {
        if (tags.length) {
          await onTag(tags);
          signal.throwIfAborted();
          // A separate collection write can fail. Retry only the unfinished work.
          setSavedTags((previous) => [...previous, ...tags]);
          setTags([]);
          setDraft({ ...draft, tags: [] });
        }
        if (collection.trim()) {
          await onCollect(collection.trim());
          signal.throwIfAborted();
        }
        onClose();
      }
    } catch (reason) {
      if (!signal.aborted)
        setError(
          reason instanceof AssistantError
            ? reason.message
            : draft
              ? "Could not save your choices. Check the project and try again."
              : "Could not get a suggestion. Check the text model in Settings and try again.",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <dialog
      ref={dialog}
      className="library-assistant"
      aria-labelledby="assistant-heading"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id="assistant-heading">
          {project ? "Summarize & organize" : "Describe a project"}
        </h2>
        <button
          type="button"
          className="library-action"
          aria-label="Close assistant"
          disabled={busy === "saving"}
          onClick={close}
        >
          ×
        </button>
      </header>
      {!provider ? (
        <>
          <p>Connect a text model to use this assistant.</p>
          <button
            type="button"
            className="library-action library-action-primary"
            onClick={() => navigate("/settings")}
          >
            Open settings
          </button>
        </>
      ) : draft?.kind === "outline" ? (
        <>
          <label>
            Project name
            <input
              maxLength={MAX_PROJECT_NAME_LENGTH}
              value={draft.title}
              disabled={!!busy}
              onChange={(event) =>
                setDraft({ ...draft, title: event.target.value })
              }
            />
          </label>
          <article tabIndex={-1}>
            {draft.sections.map((section, i) => (
              <section key={i}>
                <h3>{section.heading}</h3>
                <p>{section.text}</p>
              </section>
            ))}
          </article>
          <small>
            Accept to open this outline in a new Typst document. Review the
            content before using it.
          </small>
        </>
      ) : draft?.kind === "organization" ? (
        <>
          <article tabIndex={-1}>
            <h3>
              <bdi>{project?.name}</bdi>
            </h3>
            <p>{draft.summary}</p>
          </article>
          {!!savedTags.length && (
            <small role="status">Saved tags · {savedTags.join(", ")}</small>
          )}
          {draft.tags.length > 0 && (
            <fieldset disabled={!!busy}>
              <legend>Tags to add</legend>
              {draft.tags.map((tag) => (
                <label key={tag}>
                  <input
                    type="checkbox"
                    checked={tags.includes(tag)}
                    onChange={(event) =>
                      setTags(
                        event.target.checked
                          ? [...tags, tag]
                          : tags.filter((t) => t !== tag),
                      )
                    }
                  />
                  <bdi>{tag}</bdi>
                </label>
              ))}
            </fieldset>
          )}
          <label>
            Collection
            <input
              list="assistant-collections"
              maxLength={60}
              value={collection}
              disabled={!!busy}
              onChange={(event) => setCollection(event.target.value)}
            />
          </label>
          <datalist id="assistant-collections">
            {collections.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <small>
            {collection.trim() && !collections.includes(collection.trim())
              ? "This will create a new collection. "
              : ""}
            Clear the field to skip filing. Your document text stays unchanged.
          </small>
        </>
      ) : source !== null ? (
        <>
          {project && (
            <p>
              Review the saved excerpt from{" "}
              <strong>
                <bdi>{project.name}</bdi>
              </strong>
              . Edit it to choose what the model sees. A line of three dashes
              separates files.
            </p>
          )}
          <label>
            {project ? "Text to send" : "Project brief"}
            <textarea
              rows={project ? 7 : 4}
              maxLength={MAX_ASSISTANT_TEXT}
              disabled={!!busy}
              placeholder={
                project
                  ? "Add text to summarize"
                  : "A short physics lesson on light, with a worked example and a quiz"
              }
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <small>
            {text.length.toLocaleString()} /{" "}
            {MAX_ASSISTANT_TEXT.toLocaleString()} characters
          </small>
          <div className="assistant-disclosure">
            <strong>
              Send the text above to{" "}
              <bdi>{modelDisplayName(provider.model)}</bdi>. Charges may apply.
            </strong>
            <ProviderDestination config={provider} />
          </div>
        </>
      ) : (
        !error && <p role="status">Reading saved text…</p>
      )}
      {error && <p role="alert">{error}</p>}
      {provider && source !== null && (
        <footer>
          {busy === "generating" ? (
            <>
              <span role="status">Generating…</span>
              <button
                type="button"
                className="library-action"
                onClick={() => {
                  request.current?.abort();
                  request.current = null;
                  setBusy(null);
                }}
              >
                Cancel request
              </button>
            </>
          ) : (
            <>
              {draft && (
                <button
                  type="button"
                  className="library-action"
                  disabled={!!busy}
                  onClick={() => {
                    setError("");
                    setDraft(null);
                  }}
                >
                  Back
                </button>
              )}
              <button
                type="button"
                className="library-action library-action-primary"
                disabled={
                  !!busy ||
                  !text.trim() ||
                  (draft?.kind === "outline" && !draft.title.trim()) ||
                  (draft?.kind === "organization" &&
                    !tags.length &&
                    !collection.trim())
                }
                onClick={() => void run()}
              >
                {busy
                  ? "Saving…"
                  : draft
                    ? project
                      ? "Apply suggestions"
                      : "Accept and create"
                    : project
                      ? "Suggest organization"
                      : "Generate outline"}
              </button>
            </>
          )}
        </footer>
      )}
    </dialog>
  );
}
