import { isTemporaryConnection } from "../connection-storage.js";
import { PROVIDER_KEY } from "../provider-storage.js";
import { useEffect, useId, useRef, useState } from "react";
import {
  createModelClient,
  listModels,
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
// Suggestions remain editable: compatible servers and installed Ollama models vary.
const PRESETS = {
  "openai-compatible": {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-6.1-terra",
    upstreamId: "openai",
    models: ["gpt-6.1-terra", "gpt-4o", "gpt-4o-mini"],
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-haiku-5-5",
    upstreamId: "anthropic",
    models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
  },
  ollama: {
    baseUrl: "http://localhost:11434/v1",
    model: "",
    upstreamId: "ollama",
    models: [],
  },
} satisfies Record<
  ProviderKind,
  { baseUrl: string; model: string; upstreamId: string; models: string[] }
>;

type ProviderDraft = {
  label: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  upstreamId: string;
};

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
  const [model, setModel] = useState(config?.model ?? preset.model);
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
  const modelListId = useId();
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelStatus, setModelStatus] = useState("");
  const [filter, setFilter] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const matches = models.filter(id => id.toLowerCase().includes(filter.trim().toLowerCase()));
  const [total, setTotal] = useState(String((config?.modelTimeoutMs ?? 300000) / 1000));
  const [idle, setIdle] = useState(String((config?.modelIdleTimeoutMs ?? 60000) / 1000));
  const totalTimeout = Math.round(Number(total) * 1000);
  const idleTimeout = Math.round(Number(idle) * 1000);
  const probeRequest = useRef(0);
  const modelsRequest = useRef(0);
  const isOllama = kind === "ollama";
  const effectiveBaseUrl = baseUrl.trim() || preset.baseUrl;

  // A result belongs to the exact settings tested, never a later selection.
  useEffect(() => {
    probeRequest.current++;
    setProbe(null);
    setProbing(false);
    return () => {
      probeRequest.current++;
    };
  }, [kind, baseUrl, model, mode, apiKey, proxyUrl, upstreamId, responsesApi, total, idle]);
  useEffect(() => {
    modelsRequest.current++;
    setModels([]);
    setFilter("");
    setLoadFailed(false);
    setModelStatus("");
    setLoadingModels(false);
    return () => {
      modelsRequest.current++;
    };
  }, [kind, baseUrl, mode, apiKey, proxyUrl, upstreamId]);

  const selectKind = (next: ProviderKind) => {
    if (next === kind) return;
    drafts.current[kind] = { label, baseUrl, model, apiKey, upstreamId };
    const draft = drafts.current[next] ?? {
      ...PRESETS[next],
      label: "",
      apiKey: "",
    };
    setKind(next);
    setLabel(draft.label);
    setBaseUrl(draft.baseUrl);
    setModel(draft.model);
    setApiKey(draft.apiKey);
    setUpstreamId(draft.upstreamId);
    // Keep the chosen transport and proxy URL: the same cluster proxy can
    // serve multiple named upstreams. Credentials stay with their provider.
  };

  const build = (): ProviderConfig => ({
    kind,
    label: label || kind,
    baseUrl: effectiveBaseUrl,
    model: model.trim(),
    modelTimeoutMs: totalTimeout,
    modelIdleTimeoutMs: idleTimeout,
    isLocal:
      mode === "direct" &&
      endpointDestination(effectiveBaseUrl).scope === "loopback",
    transport:
      mode === "direct"
        ? { mode: "direct", ...(apiKey ? { apiKey } : {}) }
        : { mode: "proxy", proxyUrl, upstreamId },
    ...(kind === "openai-compatible" && responsesApi
      ? { responsesApi: true }
      : {}),
  });

  const invalidTime = (seconds: string) => {
    const value = Number(seconds);
    return value < 1 || value > 900 || Math.round(value * 1000) / 1000 !== value;
  };
  const missing = [
    !model.trim() && "model ID",
    mode === "proxy" && !proxyUrl.trim() && "proxy URL",
    mode === "proxy" && !upstreamId.trim() && "upstream ID",
  ].filter(Boolean);
  const invalid = !!missing.length || invalidTime(total) || invalidTime(idle);
  const original = config?.transport;
  const previous = PRESETS[config?.kind ?? "openai-compatible"];
  const dirty = kind !== (config?.kind ?? "openai-compatible") ||
    baseUrl !== (config?.baseUrl ?? previous.baseUrl) ||
    model !== (config?.model ?? previous.model) ||
    mode !== (original?.mode ?? "direct") ||
    (mode === "direct"
      ? apiKey !== (original?.mode === "direct" ? original.apiKey ?? "" : "")
      : original?.mode !== "proxy" || proxyUrl !== original.proxyUrl || upstreamId !== original.upstreamId) ||
    responsesApi !== (config?.responsesApi ?? false) ||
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
    const result = await listModels(build(), (url, init) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
    );
    if (request !== modelsRequest.current) return;
    setLoadingModels(false);
    setFilter("");
    if (result.ok) {
      setModels(result.models);
      setModelStatus(
        result.models.length
          ? "Available models loaded. Choose a model or enter its ID."
          : "No models returned. Enter a model ID manually.",
      );
    } else {
      setModels([]);
      setLoadFailed(true);
      setModelStatus(
        "Could not load models. Check the endpoint and credentials, or enter a model ID manually.",
      );
    }
  };

  return (
    <section className="settings" data-testid="provider-settings">
      <div className="settings-row">
        <label htmlFor={`${modelListId}-kind`}>Provider</label>
        <select
          value={kind}
          onChange={(e) => selectKind(e.target.value as ProviderKind)}
          id={`${modelListId}-kind`}
          data-testid="provider-kind"
        >
          <option value="openai-compatible">OpenAI-compatible</option>
          <option value="anthropic">Anthropic</option>
          <option value="ollama">Ollama</option>
        </select>
      </div>
      <div className="settings-row">
        <label htmlFor={`${modelListId}-baseurl`}>Base URL</label>
        <input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder={preset.baseUrl}
          id={`${modelListId}-baseurl`}
          data-testid="provider-baseurl"
        />
      </div>
      {!baseUrl.trim() && <small>Blank uses {preset.baseUrl}.</small>}
      {mode === "direct" && apiKey && changedHost && (
        <p role="alert">The destination changed. Loading models and running tests will send your key to {destination.host ?? "the configured endpoint"}. Verify the address first.</p>
      )}
      {kind === "openai-compatible" && (
        <div className="settings-row">
          <label>
            <input
              type="checkbox"
              checked={responsesApi}
              onChange={(e) => setResponsesApi(e.currentTarget.checked)}
              data-testid="provider-responses-api"
            />{" "}
            Use the Responses API
          </label>
          <p>
            OpenAI’s GPT-6 models use it automatically. Tick this for a
            compatible server or proxy upstream that expects Responses.
          </p>
        </div>
      )}
      <div className="settings-row">
        <label htmlFor={`${modelListId}-input`}>Model</label>
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          id={`${modelListId}-input`}
          list={modelListId}
          placeholder={isOllama ? "Enter an installed model ID" : preset.model}
          data-testid="provider-model"
        />
        <datalist id={modelListId} data-testid="provider-model-options">
          {[
            ...new Set([
              ...(model ? [model] : []),
              ...models,
              ...preset.models,
            ]),
          ].map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
        {mode === "direct" ? (
          <div className="settings-actions">
            <button
              onClick={() => void loadModels()}
              disabled={loadingModels}
              data-testid="provider-load-models"
            >
              {loadingModels ? "Loading…" : loadFailed ? "Retry loading models" : "Load available models"}
            </button>
          </div>
        ) : (
          <p>
            Model suggestions are editable. Your proxy’s upstream determines
            which models are available.
          </p>
        )}
        {models.length > 0 && (
          <>
            <input type="search" aria-label="Filter available models" placeholder="Filter loaded models"
              value={filter} onChange={e => setFilter(e.target.value)} />
            <div className="settings-actions">
              <span role="status">{matches.length} of {models.length} models</span>
              {filter && <button type="button" onClick={() => setFilter("")}>Clear filter</button>}
            </div>
            {matches.length > 0 && (
              <select aria-label="Choose a loaded model" value={matches.includes(model) ? model : ""}
                style={{minWidth: 0, maxWidth: "100%"}}
                onChange={event => setModel(event.target.value)}>
                <option disabled value="">Choose a loaded model</option>
                {matches.map(id => <option key={id} value={id}>{id}</option>)}
              </select>
            )}
          </>
        )}
        {modelStatus && (
          <p role="status" data-testid="provider-model-status">
            {modelStatus}
          </p>
        )}
      </div>
      <div className="settings-row">
        <label htmlFor={`${modelListId}-mode`}>Transport</label>
        <select
          value={mode}
          onChange={(e) => setMode(e.target.value as "direct" | "proxy")}
          id={`${modelListId}-mode`}
          data-testid="provider-mode"
        >
          <option value="direct">Direct</option>
          <option value="proxy">Proxy</option>
        </select>
      </div>
      <p className="settings-privacy" data-testid="provider-mode-hint">
        {isOllama
          ? "Direct: your browser calls the configured Ollama endpoint (set OLLAMA_ORIGINS). Proxy: the proxy selects the upstream endpoint."
          : "Direct: your browser calls the endpoint (key stored here). Proxy: route through @galley/proxy so the key stays server-side and CORS is handled."}
      </p>
      {mode === "direct" ? (
        <div className="settings-row">
          <label htmlFor={`${modelListId}-apikey`}>API key</label>
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Stored here; sent to the endpoint"
            id={`${modelListId}-apikey`}
            data-testid="provider-apikey"
          />
          {apiKey && <div className="settings-actions">
            <button type="button" onClick={() => setApiKey("")}>Clear draft key</button>
          </div>}
        </div>
      ) : (
        <>
          <div className="settings-row">
            <label htmlFor={`${modelListId}-proxyurl`}>Proxy URL</label>
            <input
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              id={`${modelListId}-proxyurl`}
              data-testid="provider-proxyurl"
            />
          </div>
          <div className="settings-row">
            <label htmlFor={`${modelListId}-upstream`}>Upstream id</label>
            <input
              value={upstreamId}
              onChange={(e) => setUpstreamId(e.target.value)}
              id={`${modelListId}-upstream`}
              data-testid="provider-upstream"
            />
          </div>
        </>
      )}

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
        ? <small>Saving replaces the remembered connection{mode === "direct" && apiKey ? " and stores this key in this browser" : ""}.</small>
        : <p>Use in memory until reload. This keeps any earlier saved settings.</p>}
      {missing.length > 0 && <p role="status">Enter {missing.join(", ")} to test or use this provider.</p>}
      {dirty && <div className="settings-actions">
        <span>Changes apply when you choose “Use this provider”. Tests use this draft.</span>
        <button type="button" onClick={discard}>Discard connection edits</button>
      </div>}
      <div className="settings-actions">
        <button
          onClick={() => void testConnection()}
          disabled={probing || invalid}
          data-testid="provider-test"
        >
          {probing ? "Testing…" : "Test connection"}
        </button>
        {(["streaming", "tools", "vision"] as const).map(capability => (
          <button key={capability} disabled={probing || invalid} onClick={() => void testConnection(capability)}>Test {capability}</button>
        ))}
        <p>Tests send tiny sample requests to this endpoint and may incur provider charges. Vision stays unknown until tested.</p>
        <button
          onClick={() => onSave(build(),remember)}
          disabled={invalid}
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
