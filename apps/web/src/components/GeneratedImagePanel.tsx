import {
  draftFigureText,
  figureFilename,
  figureRange,
  illustrationPrompt,
  type FigureTarget,
  type Placement,
} from "../generated-figure.js";
import { AuthoringPreview } from "./AuthoringPreview.js";
import { useEffect, useRef, useState } from "react";
import { endpointDestination, type LanguageModelClient } from "@galley/agent";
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
import { ui } from "../ui-locale.js";
import "./authoring-panels.css";
import "./generated-image-panel.css";

type Catalog =
  | { state: "loading" }
  | { state: "error"; message: string }
  | {
      state: "ready";
      partial?: boolean;
      models: Array<{ id: string; label: string }>;
    };

interface ImagePreview extends ImageFigureDetails {
  file: Blob;
  description: string;
  excerpt: string;
  customName: string;
  /** The alt text was written for the image before this one. */
  checkAltText: boolean;
  /** The last drafted text. The author did not write it, so a new draft may replace it. */
  drafted?: ImageFigureDetails;
  url: string;
  sent: string;
}

export function GeneratedImagePanel({
  open,
  target,
  retarget,
  stale,
  vision,
  destination,
  approved,
  setApproved,
  directProvider,
  onClose,
  onInsert,
}: {
  open: boolean;
  target: FigureTarget;
  stale: boolean;
  retarget: () => void;
  vision: LanguageModelClient | null;
  destination: string;
  approved: string;
  setApproved: (pair: string) => void;
  directProvider: DirectImageProvider | null;
  onClose: (keep?: boolean) => void;
  onInsert: (
    image: File,
    details: ImageFigureDetails,
    placement: Placement,
  ) => Promise<boolean>;
}) {
  const [managedCatalog, setManagedCatalog] = useState<Catalog>({
    state: "loading",
  });
  const [reload, setReload] = useState(0);
  const [prompt, setPrompt] = useState("");
  const [selection] = useState(() =>
    target.source.slice(target.from, target.to),
  );
  const [excerpt, setExcerpt] = useState(selection);
  const [style, setStyle] = useState("");
  const [placement, setPlacement] = useState<Placement>("paragraph");
  const [editing, setEditing] = useState(true);
  const [probing, setProbing] = useState(false);
  const [verified, setVerified] = useState<LanguageModelClient | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [confirmClose, setConfirmClose] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [outcome, setOutcome] = useState("");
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
  useEffect(() => {
    if (!open) setExpanded(false);
  }, [open]);
  const previewUrl = preview?.url;
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  useEffect(() => {
    const node = dialog.current;
    if (!open || !node) return;
    node.showModal();
    const viewport = window.visualViewport;
    const adjust = () => {
      node.style.setProperty(
        "--visible-height",
        (viewport?.height ?? window.innerHeight) + "px",
      );
      node.style.setProperty(
        "--visible-top",
        (viewport?.offsetTop ?? 0) + "px",
      );
    };
    adjust();
    viewport?.addEventListener("resize", adjust);
    viewport?.addEventListener("scroll", adjust);
    return () => {
      viewport?.removeEventListener("resize", adjust);
      viewport?.removeEventListener("scroll", adjust);
      node.close();
    };
  }, [open]);
  useEffect(() => {
    if (!generating) return;
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [generating]);
  const reviewing = !!preview && !editing;
  // The control that had focus leaves with the prompt form.
  useEffect(() => {
    if (reviewing) heading.current?.focus();
  }, [reviewing]);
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
  const missingPreference =
    !directProvider &&
    savedId !== null &&
    !models.some((entry) => entry.id === savedId);
  const model =
    directProvider || modelId === null
      ? models[0]
      : models.find((entry) => entry.id === modelId);

  const sent = illustrationPrompt(excerpt, prompt, style);
  const ready =
    !!vision &&
    (verified === vision ||
      vision.cachedCapabilities?.()?.supportsImageInput === true);
  const pair = JSON.stringify([
    directProvider?.baseUrl ?? "Svincolo",
    model?.id,
    destination,
    vision?.config.baseUrl,
    vision?.config.model,
  ]);
  const autoText = !!ready && pair === approved;
  const busy = generating || inserting || probing;
  const selected = target.from !== target.to;
  const range = figureRange(target, placement);
  const line = target.source.slice(0, range.from).split("\n").length;
  const filename = preview
    ? figureFilename(
        preview.file.type,
        [
          preview.caption,
          preview.altText,
          preview.description,
          preview.excerpt,
        ],
        preview.customName,
      )
    : "";
  const cancel = () => {
    generation.current?.abort();
    generation.current = null;
    setGenerating(false);
    setDrafting(false);
  };
  const close = (keep: boolean) => {
    cancel();
    setConfirmClose(false);
    onClose(keep);
  };
  const requestClose = () => {
    if (inserting) return;
    if (preview || generating || prompt || style || excerpt !== selection)
      setConfirmClose(true);
    else close(false);
  };
  const checkVision = async () => {
    if (!vision || busy) return;
    setError(undefined);
    setProbing(true);
    try {
      const caps = await vision.probe({ capability: "vision", refresh: true });
      if (!caps.supportsImageInput) throw new Error();
      setVerified(vision);
    } catch {
      setError(
        "Vision could not be verified. You can still add a caption and alt text manually.",
      );
    } finally {
      setProbing(false);
    }
  };
  const generate = async (textOnly = false) => {
    if (
      busy ||
      (textOnly ? !preview || !ready : !model || !sent || sent.length > 4000)
    )
      return;
    const request = new AbortController();
    generation.current = request;
    setGenerating(true);
    setError(undefined);
    setOutcome("");
    let writing = textOnly;
    try {
      let next = preview;
      if (!textOnly && model) {
        const file = directProvider
          ? await generateDirectImage(directProvider, sent, request.signal)
          : await generateManagedImage(model.id, sent, request.signal);
        request.signal.throwIfAborted();
        const url = URL.createObjectURL(file);
        try {
          const image = new Image();
          image.src = url;
          await image.decode();
          request.signal.throwIfAborted();
        } catch {
          URL.revokeObjectURL(url);
          throw new Error(
            "The generated image could not be displayed. Try again.",
          );
        }
        next = {
          file,
          sent,
          url,
          description: prompt,
          excerpt,
          customName: preview?.customName ?? "",
          caption: preview?.caption ?? "",
          altText: preview?.altText ?? "",
          checkAltText: !!preview?.altText.trim(),
          ...(preview?.drafted ? { drafted: preview.drafted } : {}),
        };
        setPreview(next);
        setEditing(false);
        setOutcome(ui("The image is ready to review."));
      }
      if (next && vision && (autoText || textOnly)) {
        writing = true;
        setDrafting(true);
        const initial = next;
        const text = await draftFigureText(
          vision,
          initial.file,
          initial.sent,
          request.signal,
        );
        if (!request.signal.aborted)
          setPreview((current) => {
            if (current?.file !== initial.file) return current;
            // An automatic draft fills what the author left empty. Asking for a
            // new draft replaces all text that was not edited meanwhile.
            const replace = (field: "caption" | "altText") =>
              current[field] === initial[field] &&
              (textOnly ||
                !initial[field].trim() ||
                initial[field] === initial.drafted?.[field]);
            return {
              ...current,
              ...(replace("caption") ? { caption: text.caption } : {}),
              ...(replace("altText")
                ? { altText: text.altText, checkAltText: false }
                : {}),
              drafted: text,
            };
          });
      }
    } catch (failure) {
      if (!request.signal.aborted)
        setError(
          writing
            ? "The figure is ready. Could not draft the text. Retry or write it yourself."
            : failure instanceof Error
              ? failure.message
              : "Could not generate an image.",
        );
    } finally {
      if (!textOnly && missingPreference) setChoice(undefined);
      if (generation.current === request) {
        generation.current = null;
        setGenerating(false);
        setDrafting(false);
      }
    }
  };
  const insert = async () => {
    if (!preview || busy || stale) return;
    setInserting(true);
    setError(undefined);
    try {
      const { file, altText, caption } = preview;
      const asset = new File([file], filename, { type: file.type });
      if (await onInsert(asset, { altText, caption }, placement)) close(false);
      else
        setError(
          "Could not insert here. Check your access and the insertion point.",
        );
    } catch {
      setError("Could not add the image to this project. Try again.");
    } finally {
      setInserting(false);
    }
  };
  const textControls = vision ? (
    <div className="figure-text-options">
      {ready ? (
        reviewing ? (
          <button
            type="button"
            className="authoring-secondary"
            disabled={busy}
            onClick={() => void generate(true)}
          >
            {preview?.caption || preview?.altText
              ? "Redraft text"
              : "Draft caption and alt text"}
          </button>
        ) : (
          <label>
            <input
              type="checkbox"
              checked={autoText}
              disabled={busy}
              onChange={(event) =>
                setApproved(event.target.checked ? pair : "")
              }
            />{" "}
            Draft caption and alt text
          </label>
        )
      ) : (
        <button
          type="button"
          className="authoring-secondary"
          disabled={busy}
          onClick={() => void checkVision()}
        >
          {probing ? "Checking…" : "Check vision for captions"}
        </button>
      )}
      <small>
        {!ready && "Checking sends a test image. "}Drafting sends the image and
        its prompt to {destination}. Each request may cost extra.
      </small>
    </div>
  ) : (
    <small>
      Add a caption and alt text after generation. Connect a vision model to
      draft them automatically.
    </small>
  );
  return (
    <dialog
      ref={dialog}
      className="figure-studio"
      data-testid="generated-image-panel"
      aria-labelledby="illustration-heading"
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (confirmClose) setConfirmClose(false);
        else requestClose();
      }}
    >
      <header className="authoring-header">
        <h2
          className="authoring-title"
          id="illustration-heading"
          ref={heading}
          tabIndex={-1}
        >
          {confirmClose
            ? "Close illustration?"
            : reviewing
              ? "Review figure"
              : "Create an illustration"}
        </h2>
        <button
          type="button"
          className="authoring-close"
          aria-label="Close image generator"
          disabled={inserting}
          onClick={requestClose}
        >
          ×
        </button>
      </header>
      <p role="status" className="sr-only">
        {outcome}
      </p>
      {confirmClose ? (
        <div className="authoring-body">
          <p>
            {generating && "Closing cancels the current request. "}Keep this
            draft in this project until you leave the page?
          </p>
          <div className="authoring-actions">
            <button
              type="button"
              className="authoring-secondary"
              onClick={() => setConfirmClose(false)}
            >
              Continue editing
            </button>
            <button
              type="button"
              className="authoring-secondary"
              onClick={() => close(false)}
            >
              Discard draft
            </button>
            <button
              type="button"
              className="authoring-primary"
              onClick={() => close(true)}
            >
              Keep draft
            </button>
          </div>
        </div>
      ) : (
        <>
          <div
            className="authoring-body"
            key={reviewing ? "review" : "compose"}
          >
            {!reviewing && (
              <>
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
                    <button
                      type="button"
                      disabled={generating || inserting}
                      onClick={() => setReload((count) => count + 1)}
                    >
                      Refresh models
                    </button>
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
                    Your saved image model ({savedId}) is unavailable. Change
                    the default in AI settings.{" "}
                    {models.length === 1 && (
                      <button
                        type="button"
                        className="authoring-secondary"
                        disabled={generating || inserting}
                        onClick={() => setChoice(models[0]!.id)}
                      >
                        Use {models[0]!.label} once
                      </button>
                    )}
                    {models.length > 1 &&
                      "Or choose another model for one request."}
                  </p>
                )}
                {model && (
                  <>
                    {(selected || excerpt) && (
                      <label>
                        Based on your selection
                        <textarea
                          rows={3}
                          value={excerpt}
                          disabled={busy}
                          onChange={(event) => setExcerpt(event.target.value)}
                        />
                        <small>
                          Edit this excerpt without changing the manuscript.
                        </small>
                      </label>
                    )}
                    <label>
                      Describe the image
                      <textarea
                        rows={4}
                        value={prompt}
                        autoFocus
                        disabled={busy}
                        placeholder={
                          excerpt.trim()
                            ? "Illustrate this passage. Add any details you want to emphasize."
                            : "Describe the subject, setting and composition…"
                        }
                        onChange={(event) => setPrompt(event.target.value)}
                      />
                    </label>
                    <div
                      className="figure-style"
                      role="group"
                      aria-label="Style"
                    >
                      {[
                        "",
                        "Diagram",
                        "Scientific",
                        "Artistic",
                        "Photographic",
                      ].map((value) => (
                        <button
                          type="button"
                          className="authoring-secondary"
                          key={value}
                          aria-pressed={style === value}
                          disabled={busy}
                          onClick={() => setStyle(value)}
                        >
                          {value || "Custom"}
                        </button>
                      ))}
                    </div>
                    <small>
                      {models.length === 1 && <>Using {model.label}. </>}
                      {directProvider
                        ? directHost
                          ? `Accapo sends your prompt directly to ${directHost}.`
                          : "Check the provider’s base URL in AI settings."
                        : "Accapo sends your prompt to Svincolo."}{" "}
                      {sent.length.toLocaleString()} / 4,000 characters
                    </small>
                    {sent.length > 4000 && (
                      <p role="alert">
                        Shorten the excerpt or description to fit the image
                        model.
                      </p>
                    )}
                    {textControls}
                  </>
                )}
              </>
            )}
            {reviewing && preview && (
              <>
                <div className="figure-review">
                  <button
                    type="button"
                    aria-label="Enlarge preview"
                    onClick={() => setExpanded(true)}
                  >
                    <img
                      className="generated-image-preview"
                      src={preview.url}
                      alt={preview.altText.trim() || "Generated image preview"}
                      onError={() => {
                        cancel();
                        setPreview(undefined);
                        setError(
                          "The generated image could not be displayed. Try again.",
                        );
                      }}
                    />
                    <small>Enlarge preview</small>
                  </button>
                  {expanded && (
                    <AuthoringPreview
                      image={preview.url}
                      close={() => setExpanded(false)}
                    />
                  )}
                  <div>
                    <label>
                      Caption (optional)
                      <textarea
                        rows={3}
                        value={preview.caption}
                        disabled={inserting}
                        placeholder="What should readers take away?"
                        onChange={(event) =>
                          setPreview({
                            ...preview,
                            caption: event.target.value,
                          })
                        }
                      />
                    </label>
                    <label>
                      Alt text
                      <textarea
                        rows={3}
                        value={preview.altText}
                        disabled={inserting}
                        placeholder="Describe the visual for someone who cannot see it"
                        aria-describedby={
                          preview.checkAltText ? "alt-text-check" : undefined
                        }
                        onChange={(event) =>
                          setPreview({
                            ...preview,
                            altText: event.target.value,
                            checkAltText: false,
                          })
                        }
                      />
                    </label>
                    {preview.checkAltText && (
                      <small id="alt-text-check">
                        {ui(
                          "Written for the previous image. Check that it still fits.",
                        )}
                      </small>
                    )}
                    {textControls}
                  </div>
                </div>
                <details className="figure-filename">
                  <summary>File · {filename}</summary>
                  <label>
                    Image filename
                    <input
                      type="text"
                      value={preview.customName}
                      placeholder={filename}
                      maxLength={60}
                      disabled={inserting}
                      onChange={(event) =>
                        setPreview({
                          ...preview,
                          customName: event.target.value,
                        })
                      }
                    />
                  </label>
                  <small>
                    Leave blank for an automatic name. Accapo adds a number if
                    the name is taken.
                  </small>
                </details>
                <details>
                  <summary>Image prompt</summary>
                  <p className="sent-prompt">{preview.sent}</p>
                </details>
                <label>
                  Position in {target.path} · Line {line}
                  <select
                    value={placement}
                    disabled={busy || stale}
                    onChange={(event) =>
                      setPlacement(event.target.value as Placement)
                    }
                  >
                    <option value="paragraph">
                      {selected
                        ? "After the selected paragraph"
                        : "At the captured caret"}
                    </option>
                    <option value="end">End of document</option>
                    {selected && (
                      <option value="replace">Replace selection</option>
                    )}
                  </select>
                </label>
                <div className="figure-style">
                  <button
                    type="button"
                    className="authoring-secondary"
                    disabled={busy}
                    onClick={() => setEditing(true)}
                  >
                    Edit prompt
                  </button>
                  <button
                    type="button"
                    className="authoring-secondary"
                    disabled={busy}
                    onClick={() => {
                      setPreview(undefined);
                      setError(undefined);
                      setEditing(true);
                    }}
                  >
                    Discard image
                  </button>
                </div>
              </>
            )}
            {stale && (
              <div role="alert">
                The source or location changed. Your draft is safe.
                <button
                  type="button"
                  className="authoring-secondary"
                  disabled={busy}
                  onClick={() => {
                    retarget();
                    setPlacement("paragraph");
                  }}
                >
                  Use current location
                </button>
              </div>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
          <footer className="authoring-actions">
            {generating ? (
              <>
                <span>
                  <span role="status">
                    {drafting ? "Drafting text…" : "Generating…"}
                  </span>{" "}
                  <span aria-hidden="true">{elapsed}s</span>
                </span>
                <button
                  type="button"
                  className="authoring-secondary"
                  onClick={() => {
                    cancel();
                    setOutcome(ui("Cancelled."));
                    heading.current?.focus();
                  }}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                {!reviewing && preview && (
                  <button
                    type="button"
                    className="authoring-secondary"
                    onClick={() => setEditing(false)}
                  >
                    Return to figure
                  </button>
                )}
                {reviewing ? (
                  <button
                    type="button"
                    className="authoring-primary"
                    disabled={busy || stale}
                    onClick={() => void insert()}
                  >
                    {inserting
                      ? "Inserting…"
                      : placement === "replace"
                        ? "Replace selection with figure"
                        : "Insert figure"}
                  </button>
                ) : (
                  model && (
                    <button
                      type="button"
                      className="authoring-primary"
                      disabled={busy || !sent || sent.length > 4000}
                      onClick={() => void generate()}
                    >
                      {preview ? "Regenerate image" : "Generate image"}
                    </button>
                  )
                )}
              </>
            )}
          </footer>
        </>
      )}
    </dialog>
  );
}
