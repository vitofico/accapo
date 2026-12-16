/**
 * Provider configuration & capability model.
 *
 * "Bring-your-own-model" is capability-gated, not just config-gated (GPT's
 * finding). Two endpoints with the same shape can differ in whether they
 * support streaming, tool calling, or a given auth scheme. The app must probe
 * capabilities, not assume them. See docs/providers.md.
 */

export type ProviderKind =
  | "openai-compatible" // any endpoint speaking the OpenAI Chat Completions API
  | "anthropic"
  | "ollama"; // treated as openai-compatible transport; endpoint may be remote

/**
 * How the client reaches the provider. A provider is EITHER called directly
 * from the browser, OR routed through the optional @galley/proxy (which holds
 * the key server-side and solves CORS). See docs/providers.md and ADR-0004.
 */
export type ProviderTransport =
  | {
      mode: "direct";
      /**
       * API key, when the endpoint needs one. Stored CLIENT-SIDE ONLY
       * (localStorage) and exposed by definition. Never logged, never committed,
       * redacted in all telemetry, never placed on the AgentEvent stream.
       */
      apiKey?: string;
    }
  | {
      mode: "proxy";
      /** URL of the @galley/proxy instance (often localhost / self-hosted). */
      proxyUrl: string;
      /**
       * Which env-configured upstream the proxy should forward to (an id like
       * "openai", never a URL). The key lives in the proxy, never the client.
       */
      upstreamId: string;
    };

export type CapabilityStatus = "verified" | "unsupported" | "unknown";

export interface ProviderConfig {
  kind: ProviderKind;
  /** Display label, user-chosen. */
  label: string;
  /**
   * The semantic upstream endpoint, e.g. "https://api.openai.com/v1". Used as
   * the call target in `direct` mode and for display; in `proxy` mode the proxy
   * owns the real URL and this is informational.
   */
  baseUrl: string;
  /** Model identifier as the endpoint expects it, e.g. "gpt-4o". */
  model: string;
  /** Image generation model discovered on this direct OpenAI-compatible connection. */
  imageModel?: string;
  /** Legacy model-locality hint. Privacy UI must classify the actual transport URL;
   * this flag does not prove where the endpoint or model runs. */
  isLocal: boolean;
  /** Direct browser call vs. routed through @galley/proxy. */
  transport: ProviderTransport;
  /**
   * Speak the OpenAI Responses API instead of Chat Completions. Read only for
   * `openai-compatible`: set it for a compatible server or proxy upstream that
   * expects Responses. Unset, OpenAI's own GPT-6 models still use Responses.
   */
  responsesApi?: boolean;
  /** Optional per-call deadlines; milliseconds, with generous local-model defaults. */
  modelTimeoutMs?: number;
  modelIdleTimeoutMs?: number;
}

/** Browser-visible entry from a signed-in deployment's live model catalog. */
export interface ManagedModel {
  id: string;
  upstreamModel: string;
  /** Absent when the route has no API Accapo can use for its document agent. */
  api?: "chat/completions" | "responses" | "messages";
  imageGeneration?: true;
}

export interface ManagedModelCatalog {
  models: ManagedModel[];
  partial: boolean;
}

/**
 * Result of probing a configured provider before first use. Surfaced to the
 * user via a "Test connection" button (load-bearing for good UX per GPT).
 */
export interface ProviderCapabilities {
  reachable: boolean;
  /** Measured model capabilities; absent on legacy/fake clients. */
  verified?: { streaming: CapabilityStatus; tools: CapabilityStatus; vision: CapabilityStatus };
  supportsStreaming: boolean;
  supportsToolCalls: boolean;
  /**
   * True only after an explicit sample-image probe succeeds for this selected
   * model. Transport compatibility and text reachability alone do not enable
   * multimodal affordances.
   */
  supportsImageInput: boolean;
  /** Populated when a probe fails, e.g. CORS, 401, network, model-not-found. */
  error?: string;
}
