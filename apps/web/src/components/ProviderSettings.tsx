import { isTemporaryConnection } from "../connection-storage.js";
import { PROVIDER_KEY } from "../provider-storage.js";
import { ui } from "../ui-locale.js";
import { TECHNICAL_FIELD } from "./technical-field.js";
import { useEffect, useId, useRef, useState } from "react";
import {
  createModelClient,
  listProviderModels,
  privacyStatement,
  endpointDestination,
} from "@galley/agent";
import type {
  ProviderCapabilities,
  ProviderConfig,
  ProviderKind,
} from "@galley/shared";

/**
 * Provider settings (docs/providers.md): configure a `ProviderConfig`, test the
 * connection (`probe()`), and see the honest privacy posture. The direct-mode
 * key lives in this browser only (localStorage, handled by the caller).
 */
const PRESETS = {
  "openai-compatible": {
    baseUrl: "https://api.openai.com/v1",
    upstreamId: "openai",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com/v1",
    upstreamId: "anthropic",
  },
  ollama: {
    baseUrl: "http://localhost:11434/v1",
    upstreamId: "ollama",
  },
} satisfies Record<ProviderKind, { baseUrl: string; upstreamId: string }>;

type ProviderDraft = {
  label: string;
  baseUrl: string;
  model: string;
  imageModel: string;
  apiKey: string;
  upstreamId: string;
};

type ModelListing = Awaited<ReturnType<typeof listProviderModels>>;
type AvailableModels = Extract<ModelListing, { ok: true }>;

/** Why the models could not be loaded, and what to correct. */
function listingProblem(failure: Extract<ModelListing, { ok: false }>): string {
  switch (failure.reason) {
    case "unauthorized":
      return ui("The provider rejected the API key.");
    case "network":
      return ui("The browser could not reach this address. It may be offline or may not allow browser requests.");
    case "malformed":
      return ui("This address did not return a model list. Check the base URL.");
    case "server":
      return failure.status === 404
        ? ui("No model list at this address. Check the base URL, or enter the text model ID.")
        : ui("Could not load models. The provider answered with error {status}. Try again later, or enter the text model ID.")
            .replace("{status}", String(failure.status));
    case "unsupported":
      return ui("This connection cannot list models. Enter the text model ID.");
  }
}

type SettingsProps = {
  config: ProviderConfig | null;
  onSave: (config: ProviderConfig, remember:boolean) => void;
  onUseDemo: () => void;
};

export function ProviderSettings(props: SettingsProps) {
  const [revision, reset] = useState(0);
  return <ProviderForm key={revision} {...props} discard={() => reset(n => n + 1)} />;
}

function ProviderForm({config, onSave, onUseDemo, discard}: SettingsProps & {discard: () => void}) {
  const [remember,setRemember]=useState(!isTemporaryConnection(PROVIDER_KEY));
  const [kind, setKind] = useState<ProviderKind>(
    config?.kind ?? "openai-compatible",
  );
  const preset = PRESETS[kind];
  const [label, setLabel] = useState(config?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(config?.baseUrl ?? preset.baseUrl);
  const [model, setModel] = useState(config?.model ?? "");
  const [imageModel, setImageModel] = useState(config?.imageModel ?? "");
  const [manual, setManual] = useState(!!config?.model);
  const [mode, setMode] = useState<"direct" | "proxy">(
    config?.transport.mode ?? "direct",
  );
  const [apiKey, setApiKey] = useState(
    config?.transport.mode === "direct" ? (config.transport.apiKey ?? "") : "",
  );
  const [proxyUrl, setProxyUrl] = useState(
    config?.transport.mode === "proxy"
      ? config.transport.proxyUrl
      : "http://localhost:8787",
  );
  const [upstreamId, setUpstreamId] = useState(
    config?.transport.mode === "proxy"
      ? config.transport.upstreamId
      : preset.upstreamId,
  );
  const [responsesApi, setResponsesApi] = useState(
    config?.responsesApi ?? false,
  );
  const [probe, setProbe] = useState<ProviderCapabilities | null>(null);
  const [probing, setProbing] = useState(false);

  const drafts = useRef<Partial<Record<ProviderKind, ProviderDraft>>>({});
  const fieldId = useId();
  const [catalog, setCatalog] = useState<AvailableModels>();
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelStatus, setModelStatus] = useState("");
  const [filter, setFilter] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [total, setTotal] = useState(String((config?.modelTimeoutMs ?? 300000) / 1000));
  const [idle, setIdle] = useState(String((config?.modelIdleTimeoutMs ?? 60000) / 1000));
  const totalTimeout = Math.round(Number(total) * 1000);
  const idleTimeout = Math.round(Number(idle) * 1000);
  const probeRequest = useRef(0);
  const modelsRequest = useRef(0);
  const isOllama = kind === "ollama";
  const effectiveBaseUrl = baseUrl.trim() || preset.baseUrl;
  const manualTextModel = manual || mode === "proxy";
  const textModels = catalog?.textModels ?? [];
  const matches = textModels.filter(id => id.toLowerCase().includes(filter.trim().toLowerCase()));
  const selectedTextModel =
    manualTextModel || textModels.includes(model) ? model.trim() : "";
  const directImages = mode === "direct" && kind === "openai-compatible";
  const imageModels = directImages ? (catalog?.imageModels ?? []) : [];
  const savedImageModel = directImages && (!catalog || imageModels.includes(imageModel))
    ? imageModel : "";
  const selectedImageModel = imageModels.length === 1 ? imageModels[0]! : savedImageModel;
  const advertisedApi = catalog?.textApis[selectedTextModel];
  const useResponses = advertisedApi === "responses" ||
    (advertisedApi !== "chat/completions" && responsesApi);

  // A result belongs to the exact settings tested, never a later selection.
  useEffect(() => {
    probeRequest.current++;
    setProbe(null);
    setProbing(false);
    return () => {
      probeRequest.current++;
    };
  }, [kind, effectiveBaseUrl, selectedTextModel, mode, apiKey, proxyUrl, upstreamId, useResponses, total, idle]);
  useEffect(() => () => {
    modelsRequest.current++;
  }, []);

  // Editing the connection keeps the chosen image model, as it keeps the text model.
  // A proxy hides the image model without forgetting it.
  function resetDiscovery(imageModelId = directImages ? selectedImageModel : imageModel) {
    modelsRequest.current++;
    setCatalog(undefined);
    setFilter("");
    setLoadFailed(false);
    setModelStatus("");
    setLoadingModels(false);
    setImageModel(imageModelId);
  }

  const selectKind = (next: ProviderKind) => {
    if (next === kind) return;
    drafts.current[kind] = {
      label, baseUrl, model, imageModel: selectedImageModel, apiKey, upstreamId,
    };
    const draft = drafts.current[next] ?? {
      ...PRESETS[next],
      label: "",
      model: "",
      imageModel: "",
      apiKey: "",
    };
    resetDiscovery(draft.imageModel);
    setKind(next);
    setLabel(draft.label);
    setBaseUrl(draft.baseUrl);
    setModel(draft.model);
    setManual(!!draft.model);
    setApiKey(draft.apiKey);
    setUpstreamId(draft.upstreamId);
    // Keep the chosen transport and proxy URL: the same cluster proxy can
    // serve multiple named upstreams. Credentials stay with their provider.
  };

  // Pasted values often carry a space or a line break. The drafts stay as typed.
  const key = apiKey.trim();
  const proxy = proxyUrl.trim();
  const upstream = upstreamId.trim();
  const build = (): ProviderConfig => ({
    kind,
    label: label || kind,
    baseUrl: effectiveBaseUrl,
    model: selectedTextModel,
    modelTimeoutMs: totalTimeout,
    modelIdleTimeoutMs: idleTimeout,
    ...(selectedImageModel ? { imageModel: selectedImageModel } : {}),
    isLocal:
      mode === "direct" &&
      endpointDestination(effectiveBaseUrl).scope === "loopback",
    transport:
      mode === "direct"
        ? { mode: "direct", ...(key ? { apiKey: key } : {}) }
        : { mode: "proxy", proxyUrl: proxy, upstreamId: upstream },
    ...(kind === "openai-compatible" && useResponses
      ? { responsesApi: true }
      : {}),
  });

  const invalidTime = (seconds: string) => {
    const value = Number(seconds);
    return value < 1 || value > 900 || Math.round(value * 1000) / 1000 !== value;
  };
  const missing = [
    !selectedTextModel && "a text model",
    mode === "proxy" && !proxy && "proxy URL",
    mode === "proxy" && !upstream && "upstream ID",
  ].filter(Boolean);
  const invalid = !!missing.length || invalidTime(total) || invalidTime(idle);
  const original = config?.transport;
  const previous = PRESETS[config?.kind ?? "openai-compatible"];
  const dirty = kind !== (config?.kind ?? "openai-compatible") ||
    baseUrl.trim() !== (config?.baseUrl ?? previous.baseUrl) ||
    selectedTextModel !== (config?.model ?? "") ||
    selectedImageModel !== (config?.imageModel ?? "") ||
    mode !== (original?.mode ?? "direct") ||
    (mode === "direct"
      ? key !== (original?.mode === "direct" ? original.apiKey ?? "" : "")
      : original?.mode !== "proxy" || proxy !== original.proxyUrl || upstream !== original.upstreamId) ||
    (kind === "openai-compatible" && useResponses) !== (config?.responsesApi ?? false) ||
    totalTimeout !== (config?.modelTimeoutMs ?? 300000) ||
    idleTimeout !== (config?.modelIdleTimeoutMs ?? 60000) ||
    remember === isTemporaryConnection(PROVIDER_KEY);
  const destination = endpointDestination(effectiveBaseUrl);
  const baseline = config?.kind === kind ? config.baseUrl : preset.baseUrl;
  const changedHost = destination.host !== endpointDestination(baseline).host ||
    effectiveBaseUrl.split(":")[0]?.toLowerCase() !== baseline.split(":")[0]?.toLowerCase();

  const testConnection = async (capability: "connection" | "streaming" | "tools" | "vision" = "connection") => {
    const request = ++probeRequest.current;
    setProbing(true);
    setProbe(null);
    try {
      const result = await createModelClient(build()).probe({ capability, refresh: true });
      if (request === probeRequest.current) setProbe(result);
    } catch (err) {
      if (request === probeRequest.current)
        setProbe({
          reachable: false,
          supportsStreaming: false,
          supportsToolCalls: false,
          supportsImageInput: false,
          error: err instanceof Error ? err.message : String(err),
        });
    } finally {
      if (request === probeRequest.current) setProbing(false);
    }
  };

  const loadModels = async () => {
    const request = ++modelsRequest.current;
    setLoadingModels(true);
    setLoadFailed(false);
    setModelStatus("");
    const result = await listProviderModels(build(), (url, init) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
    );
    if (request !== modelsRequest.current) return;
    setLoadingModels(false);
    setFilter("");
    if (result.ok) {
      setCatalog(result);
      if (result.textModels.length > 0) {
        setManual(false);
        if (result.textModels.length === 1) setModel(result.textModels[0]!);
      } else {
        setManual(true);
      }
      setModelStatus(
        result.textModels.length
          ? "Connected"
          : "Connected. This provider did not list any text models.",
      );
    } else {
      setCatalog(undefined);
      setLoadFailed(true);
      setManual(true);
      setModelStatus(listingProblem(result));
    }
  };

  return (
    <section className="settings" data-testid="provider-settings">
      <div className="settings-row">
        <label htmlFor={`${fieldId}-kind`}>Provider</label>
        <select
          id={`${fieldId}-kind`}
          value={kind}
          onChange={(e) => selectKind(e.target.value as ProviderKind)}
          data-testid="provider-kind"
        >
          <option value="openai-compatible">OpenAI-compatible</option>
          <option value="anthropic">Anthropic</option>
          <option value="ollama">Ollama</option>
        </select>
      </div>
      {mode === "direct" && (
        <>
          <label className="settings-row">
            Base URL
            <input
              {...TECHNICAL_FIELD}
              inputMode="url"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.currentTarget.value);
                resetDiscovery();
              }}
              placeholder={preset.baseUrl}
              data-testid="provider-baseurl"
            />
          </label>
          {!baseUrl.trim() && <small>Blank uses {preset.baseUrl}.</small>}
          {apiKey && changedHost && (
            <p role="alert">The destination changed. Loading models and running tests will send your key to {destination.host ?? "the configured endpoint"}. Verify the address first.</p>
          )}
          {!isOllama && (
            <label className="settings-row">
              API key
              <input
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.currentTarget.value);
                  resetDiscovery();
                }}
                placeholder="Stored in this browser"
                data-testid="provider-apikey"
              />
            </label>
          )}
          <div className="settings-actions">
            {apiKey && <button type="button" onClick={() => {setApiKey(""); resetDiscovery();}}>Clear draft key</button>}
            <button
              type="button"
              onClick={() => void loadModels()}
              disabled={loadingModels}
              data-testid="provider-load-models"
            >
              {loadingModels
                ? "Connecting…"
                : loadFailed ? "Retry loading models" : catalog ? "Refresh models" : "Connect and load models"}
            </button>
          </div>
        </>
      )}
      {modelStatus && (
        <p role="status" data-testid="provider-model-status">
          {modelStatus}
        </p>
      )}
      {!manualTextModel && textModels.length > 1 && (
        <div className="settings-row">
          <input type="search" aria-label="Filter available models" placeholder="Filter loaded models"
            value={filter} onChange={e => setFilter(e.target.value)} />
          <div className="settings-actions">
            <span role="status">{matches.length} of {textModels.length} models</span>
            {filter && <button type="button" onClick={() => setFilter("")}>Clear filter</button>}
          </div>
        </div>
      )}
      {manualTextModel ? (
        <label className="settings-row">
          Text model ID
          <input
            {...TECHNICAL_FIELD}
            value={model}
            onChange={(event) => setModel(event.currentTarget.value)}
            placeholder={isOllama ? "Enter an installed model ID" : "Enter the provider’s model ID"}
            data-testid="provider-model"
          />
        </label>
      ) : textModels.length > 0 && (
        <label className="settings-row">
          Text model
          <select
            value={selectedTextModel}
            onChange={(event) => setModel(event.currentTarget.value)}
            disabled={loadingModels}
            data-testid="provider-text-model"
          >
            <option value="">Choose a text model</option>
            {selectedTextModel && !matches.includes(selectedTextModel) && (
              <option value={selectedTextModel}>{selectedTextModel} (current)</option>
            )}
            {matches.map((id) => (
              <option key={id} value={id}>{id}</option>
            ))}
          </select>
        </label>
      )}
      {mode === "direct" && (!manual || textModels.length > 0) && (
        <div className="settings-actions">
          <button type="button" onClick={() => setManual(!manual)}>
            {manual ? "Choose a discovered text model" : "Enter text model ID manually"}
          </button>
        </div>
      )}
      {imageModels.length > 1 ? (
        <label className="settings-row">
          Image model
          <select
            value={selectedImageModel}
            onChange={(event) => setImageModel(event.currentTarget.value)}
            disabled={loadingModels}
          >
            <option value="">Choose an image model (optional)</option>
            {imageModels.map((id) => (
              <option key={id} value={id}>{id}</option>
            ))}
          </select>
        </label>
      ) : selectedImageModel && (
        <p className="settings-row">
          Image model <strong>{selectedImageModel}</strong>
        </p>
      )}
      <details open={config?.transport.mode === "proxy"}>
        <summary>Advanced connection settings</summary>
        <div className="settings-row">
          <label>
            <input
              type="checkbox"
              checked={mode === "proxy"}
              onChange={(event) => {
                setMode(event.currentTarget.checked ? "proxy" : "direct");
                resetDiscovery();
              }}
              data-testid="provider-mode"
            />{" "}
            Use a proxy server
          </label>
          <p data-testid="provider-mode-hint">
            {isOllama
              ? "Enable this if an administrator gave you a proxy URL. To connect straight to Ollama, configure OLLAMA_ORIGINS on the Ollama server."
              : "Enable this if an administrator gave you a proxy URL. The server supplies the API key."}
          </p>
        </div>
        {mode === "proxy" && (
          <>
            <label className="settings-row">
              Proxy URL
              <input
                {...TECHNICAL_FIELD}
                inputMode="url"
                value={proxyUrl}
                onChange={(e) => setProxyUrl(e.target.value)}
                data-testid="provider-proxyurl"
              />
            </label>
            <label className="settings-row">
              Upstream ID
              <input
                {...TECHNICAL_FIELD}
                value={upstreamId}
                onChange={(e) => setUpstreamId(e.target.value)}
                data-testid="provider-upstream"
              />
            </label>
          </>
        )}
        {kind === "openai-compatible" && (
          <div className="settings-row">
            <label>
              <input
                type="checkbox"
                checked={useResponses}
                disabled={!!advertisedApi}
                onChange={(e) => setResponsesApi(e.currentTarget.checked)}
                data-testid="provider-responses-api"
              />{" "}
              Use the Responses API
            </label>
            <p>{advertisedApi
              ? "Accapo uses the API advertised for this text model."
              : "Enable this if your provider requires the Responses API."}</p>
          </div>
        )}
      </details>

      <p className="settings-privacy" data-testid="provider-privacy">
        {privacyStatement(build())}
      </p>

      <div className="settings-row">
        <label>Model total timeout (seconds) <input type="number" min="1" max="900" step="0.001"
          aria-invalid={invalidTime(total)} value={total} onChange={e => setTotal(e.target.value)} /></label>
        <label>Stream idle timeout (seconds) <input type="number" min="1" max="900" step="0.001"
          aria-invalid={invalidTime(idle)} value={idle} onChange={e => setIdle(e.target.value)} /></label>
        {invalidTime(total) || invalidTime(idle)
          ? <span role="alert">Enter 1–900 seconds with up to three decimal places.</span>
          : <small>{idleTimeout > totalTimeout
            ? "The total limit will expire before a longer idle wait can finish."
            : "Idle limits the wait between updates. Total limits the whole request."}</small>}
        {(total !== "300" || idle !== "60") && <div className="settings-actions">
          <button type="button" onClick={() => {setTotal("300"); setIdle("60");}}>Reset timeouts</button>
        </div>}
      </div>
      <label><input type="checkbox" data-testid="provider-remember" checked={remember} onChange={event=>setRemember(event.target.checked)}/> Remember on this device</label>
      {remember
        ? <small>Saving replaces the remembered connection{mode === "direct" && key ? " and stores this key in this browser" : ""}.</small>
        : <p>Use in memory until reload. This keeps any earlier saved settings.</p>}
      {missing.length > 0 && <p role="status">Enter {missing.join(", ")} to test or use this provider.</p>}
      {dirty && <div className="settings-actions">
        <span>Changes apply when you choose “Use this provider”. Tests use this draft.</span>
        <button type="button" onClick={discard}>Discard connection edits</button>
      </div>}
      <div className="settings-actions">
        <button
          onClick={() => void testConnection()}
          disabled={probing || loadingModels || invalid}
          data-testid="provider-test"
        >
          {probing ? "Testing…" : "Test text model"}
        </button>
        {(["streaming", "tools", "vision"] as const).map(capability => (
          <button key={capability} disabled={probing || loadingModels || invalid} onClick={() => void testConnection(capability)}>Test {capability}</button>
        ))}
        <p>Tests send tiny sample requests to this endpoint and may incur provider charges. Vision stays unknown until tested.</p>
        <button
          onClick={() => onSave(build(),remember)}
          disabled={loadingModels || invalid}
          data-testid="provider-save"
        >
          Use this provider
        </button>
        <button onClick={onUseDemo} data-testid="provider-use-demo">
          Use Demo
        </button>
      </div>

      {probe && (
        <p
          className={`settings-probe ${probe.reachable ? "ok" : "err"}`}
          role="status"
          data-testid="provider-probe-result"
        >
          {probe.reachable
            ? `✓ Reachable · tools: ${probe.verified?.tools ?? "unknown"} · streaming: ${probe.verified?.streaming ?? "unknown"} · vision: ${probe.verified?.vision ?? "unknown"}`
            : `✗ ${probe.error ?? "unreachable"}`}
        </p>
      )}
    </section>
  );
}
