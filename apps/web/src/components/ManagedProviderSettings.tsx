import { useEffect, useRef, useState } from "react";
import { createModelClient } from "@galley/agent";
import type {
  ManagedModelCatalog,
  ProviderCapabilities,
  ProviderConfig,
} from "@galley/shared";
import {
  isManagedProvider,
  loadManagedCatalog,
  managedModelLabel,
  managedProviderConfig,
} from "../managed-provider.js";
import {
  loadStoredImageModel,
  saveStoredImageModel,
} from "../provider-storage.js";
import { ProviderSettings } from "./ProviderSettings.js";
import { isTemporaryConnection } from "../connection-storage.js";
import { PROVIDER_KEY } from "../provider-storage.js";
import { ui } from "../ui-locale.js";

type CatalogState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; catalog: ManagedModelCatalog };

export function ManagedProviderSettings({
  label,
  config,
  onSave,
  onUseDemo,
}: {
  label: string;
  config: ProviderConfig | null;
  onSave: (config: ProviderConfig, remember: boolean) => void;
  onUseDemo: () => void;
}) {
  const connected = isManagedProvider(config);
  const [remember, setRemember] = useState(!isTemporaryConnection(PROVIDER_KEY));
  const [selectedId, setSelectedId] = useState(
    connected ? (config?.model ?? "") : "",
  );
  const [imageModelId, setImageModelId] = useState(loadStoredImageModel);
  const [imageSaveFailed, setImageSaveFailed] = useState(false);
  const [custom, setCustom] = useState(!!config && !connected);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [catalogState, setCatalogState] = useState<CatalogState>({
    status: "loading",
  });
  const [refresh, setRefresh] = useState(0);
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const catalog = await loadManagedCatalog(controller.signal);
        if (!controller.signal.aborted)
          setCatalogState({ status: "ready", catalog });
      } catch (error) {
        if (!controller.signal.aborted) {
          setCatalogState({
            status: "failed",
            message:
              error instanceof Error &&
              error.message === "Sign in again to load models."
                ? error.message
                : `Could not connect to ${label}.`,
          });
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [label, refresh]);

  const models =
    catalogState.status === "ready" ? catalogState.catalog.models : [];
  const textModels = models.filter((entry) => entry.api);
  const imageModels = models.filter((entry) => entry.imageGeneration);
  const imageModelUnavailable =
    imageModelId !== null &&
    !imageModels.some((entry) => entry.id === imageModelId);
  const model = textModels.find((entry) => entry.id === selectedId);
  const saved =
    connected &&
    config &&
    textModels.find((entry) => entry.id === config.model);
  const selectedIsActive = !!(
    model &&
    saved &&
    model.id === saved.id &&
    (model.api === "messages"
      ? config?.kind === "anthropic"
      : config?.kind === "openai-compatible" &&
        (config.responsesApi === true) === (model.api === "responses"))
  );

  // The model in use, with a different choice about remembering it.
  const rememberChanged =
    selectedIsActive && remember === isTemporaryConnection(PROVIDER_KEY);

  const refreshModels = () => {
    setNotice(undefined);
    setCatalogState({ status: "loading" });
    setRefresh((version) => version + 1);
  };

  const useModel = async () => {
    if (!model || checking) return;
    // Already tested and in use: do not repeat the billed tool test.
    if (rememberChanged && config) return onSave(config, remember);
    const provider = managedProviderConfig(model);
    if (!provider) return;
    provider.modelTimeoutMs = config?.modelTimeoutMs ?? 300_000;
    provider.modelIdleTimeoutMs = config?.modelIdleTimeoutMs ?? 60_000;
    const request = ++attempt.current;
    setChecking(true);
    setNotice(undefined);
    let capabilities: ProviderCapabilities | undefined;
    try {
      capabilities = await createModelClient(provider).probe({ capability: "tools", refresh: true });
    } catch {
      // Preserve the current model if the check cannot run.
    }
    if (attempt.current !== request) return;
    setChecking(false);
    const name = managedModelLabel(model);
    // A probe error means the check did not finish, even for a model that answered before.
    if (capabilities?.reachable && capabilities.supportsToolCalls)
      onSave(provider, remember);
    else if (capabilities?.reachable && capabilities.error === undefined)
      setNotice(
        ui("{model} answered but cannot use tools, which the agent needs. Choose another model.")
          .replace("{model}", name),
      );
    else
      setNotice(
        [
          ui("Could not use {model}. Try again or choose another model.").replace("{model}", name),
          capabilities?.error,
        ].filter(Boolean).join(" "),
      );
  };

  return (
    <>
      {custom ? (
        <ProviderSettings
          config={connected ? null : config}
          onSave={onSave}
          onUseDemo={onUseDemo}
        />
      ) : (
        <div className="settings">
          {catalogState.status === "loading" && (
            <p role="status">Connecting to {label}…</p>
          )}
          {catalogState.status === "failed" && (
            <p role="alert">{catalogState.message}</p>
          )}
          {catalogState.status === "ready" && (
            <>
              {textModels.length > 0 ? (
                <>
                  <label className="settings-row">
                    Text model
                    <select
                      value={model?.id ?? ""}
                      disabled={checking}
                      onChange={(event) => {
                        setSelectedId(event.currentTarget.value);
                        setNotice(undefined);
                      }}
                    >
                      <option value="">Choose a text model</option>
                      {textModels.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {managedModelLabel(entry)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="settings-privacy">
                    When you use the agent, document context goes through{" "}
                    {label} to the selected text model.
                  </p>
                  <label><input type="checkbox" checked={remember} onChange={event => setRemember(event.currentTarget.checked)} /> Remember on this device</label>
                  {!remember && <p>Use in memory until reload. This keeps any earlier saved settings.</p>}
                  <p>Choosing a text model sends a tiny tool test through {label} and may incur provider charges.</p>
                  <div className="settings-actions">
                    <button
                      type="button"
                      disabled={!model || checking || (selectedIsActive && !rememberChanged)}
                      onClick={() => void useModel()}
                    >
                      {checking
                        ? "Checking text model…"
                        : rememberChanged
                          ? ui("Save choice")
                          : selectedIsActive
                          ? "Text model connected"
                          : "Use this text model"}
                    </button>
                  </div>
                </>
              ) : (
                <p role="status">
                  {label} has no text models available for this connection.
                </p>
              )}
              {connected && !saved && (
                <p role="status">
                  Your saved text model is unavailable. Choose another model to
                  continue.
                </p>
              )}
              {notice && (
                <p className="settings-probe err" role="alert">
                  {notice}
                </p>
              )}
              {(imageModels.length > 0 || imageModelId !== null) && (
                <>
                <label className="settings-row">
                  Default image model
                  <select
                    value={imageModelId ?? ""}
                    aria-describedby="image-model-lifetime"
                    onChange={(event) => {
                      const id = event.currentTarget.value || null;
                      const result = saveStoredImageModel(id);
                      setImageSaveFailed(!result.ok);
                      if (result.ok) setImageModelId(id);
                    }}
                  >
                    <option value="">Automatic</option>
                    {imageModelId !== null && imageModelUnavailable && (
                      <option value={imageModelId} disabled>
                        {imageModelId} (unavailable)
                      </option>
                    )}
                    {imageModels.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {managedModelLabel(entry)}
                      </option>
                    ))}
                  </select>
                </label>
                <p id="image-model-lifetime" className="settings-privacy">
                  The image preference is saved immediately on this device,
                  even for a temporary text connection. Automatic uses the
                  first available image model.
                </p>
                {imageSaveFailed && (
                  <p role="alert">Could not confirm the image preference on this device. Check browser storage and try again.</p>
                )}
                </>
              )}
              {imageModelUnavailable && (
                <p role="status">Your saved image model is unavailable.</p>
              )}
              {catalogState.catalog.partial && (
                <p role="status">
                  {label} returned only part of its model catalog.
                </p>
              )}
            </>
          )}
          <div className="settings-actions">
            {catalogState.status !== "loading" && (
              <button type="button" disabled={checking} onClick={refreshModels}>
                {catalogState.status === "failed"
                  ? "Retry connection"
                  : "Refresh models"}
              </button>
            )}
            <button type="button" disabled={checking} onClick={onUseDemo}>
              Use Demo
            </button>
          </div>
        </div>
      )}
      <button
        type="button"
        disabled={checking}
        onClick={() => setCustom(!custom)}
      >
        {custom ? `Back to ${label}` : "Set up a custom provider"}
      </button>
    </>
  );
}
