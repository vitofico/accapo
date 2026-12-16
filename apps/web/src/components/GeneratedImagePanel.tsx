import { AuthoringPreview } from "./AuthoringPreview.js";
import { useEffect, useRef, useState } from "react";
import { endpointDestination } from "@galley/agent";
import type { ImageFigureDetails } from "../binary-upload.js";
import {
  generateDirectImage,
  type DirectImageProvider,
} from "../direct-image.js";
import {
  generateManagedImage,
  loadManagedCatalog,
  managedModelLabel,
} from "../managed-provider.js";
import { modelDisplayName } from "../model-display-name.js";
import { loadStoredImageModel } from "../provider-storage.js";
import "./authoring-panels.css";
import "./generated-image-panel.css";

type Catalog =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; partial?: boolean; models: Array<{ id: string; label: string }> };

interface ImagePreview extends ImageFigureDetails {
  file: File;
  url: string;
}

export function GeneratedImagePanel({
  open,
  directProvider,
  onClose,
  onInsert,
}: {
  open: boolean;
  directProvider: DirectImageProvider | null;
  onClose: () => void;
  onInsert: (image: File, details: ImageFigureDetails) => Promise<boolean>;
}) {
  const [managedCatalog, setManagedCatalog] = useState<Catalog>({
    state: "loading",
  });
  const [reload, setReload] = useState(0);
  const [prompt, setPrompt] = useState("");
  const [savedId, setSavedId] = useState(loadStoredImageModel);
  const [choice, setChoice] = useState<string>();
  const [preview, setPreview] = useState<ImagePreview>();
  const [generating, setGenerating] = useState(false);
  const [inserting, setInserting] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open || directProvider) return;
    setManagedCatalog({ state: "loading" });
    setSavedId(loadStoredImageModel());
    setChoice(undefined);
    const request = new AbortController();
    void loadManagedCatalog(request.signal)
      .then(({ models, partial }) => {
        if (!request.signal.aborted)
          setManagedCatalog({
            state: "ready",
            partial,
            models: models
              .filter((model) => model.imageGeneration)
              .map((model) => ({
                id: model.id,
                label: managedModelLabel(model),
              })),
          });
      })
      .catch((failure) => {
        if (!request.signal.aborted) {
          setManagedCatalog({
            state: "error",
            message:
              failure instanceof Error &&
              failure.message.startsWith("Sign in again")
                ? failure.message
                : "Could not load Svincolo’s image models.",
          });
        }
      });
    return () => request.abort();
  }, [directProvider, open, reload]);
  useEffect(() => () => generation.current?.abort(), []);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (!open) setExpanded(false); }, [open]);
  const previewUrl = preview?.url;
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  if (!open) return null;
  const catalog: Catalog = directProvider
    ? {
        state: "ready",
        models: [
          {
            id: directProvider.model,
            label: modelDisplayName(directProvider.model),
          },
        ],
      }
    : managedCatalog;
  const directHost = directProvider
    ? endpointDestination(directProvider.baseUrl).host
    : null;
  const models = catalog.state === "ready" ? catalog.models : [];
  const modelId = choice ?? savedId;
  const missingPreference = !directProvider && savedId !== null &&
    !models.some((entry) => entry.id === savedId);
  const model =
    directProvider || modelId === null
      ? models[0]
      : models.find((entry) => entry.id === modelId);

  const generate = async () => {
    if (!model || !prompt.trim() || generating || inserting) return;
    const request = new AbortController();
    generation.current = request;
    setGenerating(true);
    setError(undefined);
    try {
      const file = directProvider
        ? await generateDirectImage(
            directProvider,
            prompt.trim(),
            request.signal,
          )
        : await generateManagedImage(model.id, prompt.trim(), request.signal);
      if (!request.signal.aborted)
        setPreview({
          file,
          url: URL.createObjectURL(file),
          altText: "",
          caption: "",
        });
    } catch (failure) {
      if (!request.signal.aborted)
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not generate an image.",
        );
    } finally {
      if (missingPreference) setChoice(undefined);
      if (!request.signal.aborted) setGenerating(false);
      if (generation.current === request) generation.current = null;
    }
  };

  const insert = async () => {
    if (!preview || inserting || generating) return;
    setInserting(true);
    setError(undefined);
    try {
      const { file, altText, caption } = preview;
      if (!(await onInsert(file, { altText, caption }))) {
        setError("Could not add the image to this project. Try again.");
        return;
      }
      setPreview(undefined);
      onClose();
    } catch {
      setError("Could not add the image to this project. Try again.");
    } finally {
      setInserting(false);
    }
  };

  return (
    <div
      className="authoring-panel authoring-panel--docked"
      data-testid="generated-image-panel"
    >
      <header className="authoring-header">
        <h2 className="authoring-title">Generate an image</h2>
        <button
          type="button"
          className="authoring-close"
          aria-label="Close image generator"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="authoring-body">
        {catalog.state === "loading" && (
          <p role="status">Loading image models…</p>
        )}
        {catalog.state === "error" && (
          <>
            <p role="alert">{catalog.message}</p>
            <button
              type="button"
              className="authoring-secondary"
              onClick={() => {
                setManagedCatalog({ state: "loading" });
                setReload((count) => count + 1);
              }}
            >
              Retry
            </button>
          </>
        )}
        {catalog.state === "ready" && models.length === 0 && (
          <p role="status">
            Svincolo has no image models available for this connection.
          </p>
        )}
        {catalog.state === "ready" && catalog.partial && (
          <p role="status">
            Only part of the catalog is available.{" "}
            <button type="button" disabled={generating || inserting}
              onClick={() => setReload(count => count + 1)}>Refresh models</button>
          </p>
        )}
        {models.length > 1 && (
          <label>
            Image model
            <select
              value={model?.id ?? ""}
              disabled={generating || inserting}
              onChange={(event) => setChoice(event.currentTarget.value)}
            >
              {!model && (
                <option value="" disabled>
                  Choose an image model
                </option>
              )}
              {models.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {catalog.state === "ready" && missingPreference && !model && (
          <p role="status">
            Your saved image model ({savedId}) is unavailable. Change the
            default in AI settings.{" "}
            {models.length === 1 && (
              <button type="button" className="authoring-secondary"
                disabled={generating || inserting}
                onClick={() => setChoice(models[0]!.id)}>
                Use {models[0]!.label} once
              </button>
            )}
            {models.length > 1 && "Or choose another model for one request."}
          </p>
        )}
        {model && (
          <>
            <label className="generated-image-prompt">
              Describe the image
              <textarea
                rows={4}
                maxLength={4000}
                value={prompt}
                onChange={(event) => setPrompt(event.currentTarget.value)}
                disabled={generating || inserting}
              />
            </label>
            <p className="authoring-status">
              {models.length === 1 && <>Using {model.label}. </>}
              {directProvider
                ? directHost
                  ? `Accapo sends your prompt directly to ${directHost}.`
                  : "Check the provider’s base URL in AI settings."
                : "Accapo sends your prompt to Svincolo."}
            </p>
            <div className="authoring-actions">
              <button
                type="button"
                className="authoring-primary"
                disabled={!prompt.trim() || generating || inserting}
                onClick={() => void generate()}
              >
                {generating
                  ? "Generating…"
                  : preview
                    ? "Generate again"
                    : "Generate image"}
              </button>
              {generating && (
                <button
                  type="button"
                  className="authoring-secondary"
                  onClick={() => {
                    generation.current?.abort();
                    setGenerating(false);
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {preview && (
          <>
            <img
              className="generated-image-preview"
              src={preview.url}
              alt={preview.altText.trim() || "Generated image preview"}
              onError={() => {
                setPreview(undefined);
                setError(
                  "The generated image could not be displayed. Try again.",
                );
              }}
            />
            <button type="button" className="authoring-secondary" onClick={() => setExpanded(true)}>Enlarge preview</button>
            {expanded && <AuthoringPreview image={preview.url} close={() => setExpanded(false)} />}
            <label className="generated-image-prompt">
              Alt text
              <textarea
                rows={2}
                placeholder="Describe the image for someone who cannot see it"
                value={preview.altText}
                onChange={(event) =>
                  setPreview({ ...preview, altText: event.currentTarget.value })
                }
                disabled={generating || inserting}
              />
            </label>
            <label className="generated-image-prompt">
              Caption (optional)
              <textarea
                rows={2}
                value={preview.caption}
                onChange={(event) =>
                  setPreview({ ...preview, caption: event.currentTarget.value })
                }
                disabled={generating || inserting}
              />
            </label>
            <div className="authoring-actions">
              <button
                type="button"
                className="authoring-primary"
                disabled={generating || inserting}
                onClick={() => void insert()}
              >
                {inserting ? "Inserting…" : "Insert image"}
              </button>
              <button
                type="button"
                className="authoring-secondary"
                disabled={generating || inserting}
                onClick={() => setPreview(undefined)}
              >
                Discard image
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
