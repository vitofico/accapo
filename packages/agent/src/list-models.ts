/**
 * Discover text and image model choices from the configured provider's catalog.
 * The request uses the same endpoint and credentials as the model client.
 *
 * Per provider:
 *   - ollama            → `GET {host}/api/tags`  → `{ models: [{ name }] }`
 *                         (native "ask Ollama which models are installed"; the
 *                         configured baseUrl ends in `/v1`, stripped to the host).
 *   - openai-compatible → `GET {baseUrl}/models` → `{ data: [{ id }] }`
 *   - anthropic         → `GET {baseUrl}/models` → `{ data: [{ id }] }`
 *
 * Transport: model listing is a DIRECT-mode feature. Any provider on the proxy
 * transport (including a self-hosted Ollama reached via @galley/proxy) reports
 * `unsupported` here and the UI falls back to the configured model id — the
 * picker uses each provider's native list endpoint, which the proxy's `/forward`
 * relay doesn't expose as a discoverable models GET.
 *
 * Security: the auth header (direct key) comes from `resolveTransport`; it is
 * NEVER logged or echoed — failures are typed reasons only, never the request.
 */

import type { ProviderConfig } from "@galley/shared";
import { resolveTransport } from "./provider-transport.js";

/** Bound the parse so a hostile/huge body can't blow memory or the picker list. */
const MAX_MODELS = 500;
/** Reject absurd model ids (defense-in-depth; real ids are short). */
const MAX_MODEL_ID_LEN = 200;
/** A models list is tiny; reject an oversized body up front (Content-Length). */
const MAX_RESPONSE_BYTES = 2_000_000;

type ListingFailure =
  | { ok: false; reason: "unsupported" | "unauthorized" | "network" | "malformed" }
  | { ok: false; reason: "server"; status: number };
type TextApi = "chat/completions" | "responses" | "messages";
export type ListModelsResult = { ok: true; models: string[] } | ListingFailure;
export type ListProviderModelsResult =
  | {
      ok: true;
      textModels: string[];
      imageModels: string[];
      /** An unambiguous text API, when the catalog explicitly advertises one. */
      textApis: Partial<Record<string, TextApi>>;
    }
  | ListingFailure;

// Dedicated IDs supported by OpenAI's Images API, including legacy compatible endpoints.
const OPENAI_IMAGE_MODELS = new Set([
  "gpt-image-1",
  "gpt-image-1-mini",
  "gpt-image-1.5",
  "gpt-image-2",
  "gpt-image-2-2026-04-21",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-flare-2026-09-08",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.5-sunburst-2026-09-08",
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
  "chatgpt-image-latest",
  "dall-e-2",
  "dall-e-3",
]);

const NON_TEXT_IDS = [
  /^(?:text-embedding|text-similarity|text-search|code-search|text-moderation|omni-moderation)-/,
  /^(?:tts-1|whisper-1|gpt-(?:4o-)?realtime)(?:-|$)/,
  /^gpt-4o(?:-mini)?-(?:transcribe|tts|realtime)(?:-|$)/,
  /^(?:sora(?:-2)?|davinci-002|babbage-002|gpt-3\.5-turbo-instruct)(?:-|$)/,
  /^(?:embeddinggemma(?:-2)?|nomic-embed-text(?:-v2-moe)?|mxbai-embed-large|snowflake-arctic-embed2?|all-minilm|bge-m3|qwen3-embedding)(?::|$)/,
];

/** Strip a trailing `/v1` (and any trailing slash) to reach an Ollama host root. */
function ollamaHost(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function advertisedEndpoints(
  model: Record<string, unknown>,
  isSvincolo: boolean,
): string[] | undefined {
  const surfaces = asRecord(model.surfaces);
  if (isSvincolo || surfaces) {
    // Managed chat only accepts one non-streaming response without tools.
    return [
      ...(surfaces?.chat === "raw" ? ["chat/completions"] : []),
      ...(surfaces?.responses === "raw" ? ["responses"] : []),
      ...(surfaces?.messages === "raw" ? ["messages"] : []),
      ...(surfaces?.images === "raw" ? ["images/generations"] : []),
    ];
  }
  if (Array.isArray(model.supported_endpoints)) {
    return model.supported_endpoints
      .filter((endpoint): endpoint is string => typeof endpoint === "string")
      .map((endpoint) => endpoint.replace(/^\/?(?:v1\/)?/, ""));
  }
  return undefined;
}

function modelChoices(
  entries: unknown[],
  kind: ProviderConfig["kind"],
  isSvincolo: boolean,
): Extract<ListProviderModelsResult, { ok: true }> {
  const textModels = new Map<string, TextApi | "multiple" | undefined>();
  const imageModels = new Set<string>();
  const idField = kind === "ollama" ? "name" : "id";
  for (const entry of entries) {
    const model = asRecord(entry);
    if (!model || typeof model[idField] !== "string") continue;
    const id = model[idField].trim();
    if (!id || id.length > MAX_MODEL_ID_LEN) continue;

    const endpoints = advertisedEndpoints(model, isSvincolo);
    let text = false;
    let image = false;
    let api: TextApi | undefined;
    if (endpoints) {
      if (kind === "anthropic") {
        text = endpoints.includes("messages");
        if (text) api = "messages";
      } else {
        const chat = endpoints.includes("chat/completions");
        const responses = kind === "openai-compatible" && endpoints.includes("responses");
        text = chat || responses;
        if (chat !== responses) api = responses ? "responses" : "chat/completions";
        image = kind === "openai-compatible" && endpoints.includes("images/generations");
      }
    } else {
      // Plain catalogs (including OpenAI's own) often return only model IDs.
      // Keep unknown IDs available for text, with narrow exceptions for known
      // dedicated models and explicit embedding-only capability flags.
      const dedicatedImage = OPENAI_IMAGE_MODELS.has(id);
      image = kind === "openai-compatible" && dedicatedImage;
      const embeddingOnly =
        Array.isArray(model.capabilities) &&
        model.capabilities.includes("embedding") &&
        !model.capabilities.includes("completion");
      text = !dedicatedImage && !embeddingOnly && !NON_TEXT_IDS.some((pattern) => pattern.test(id));
    }
    if (text && (textModels.has(id) || textModels.size < MAX_MODELS)) {
      const previous = textModels.get(id);
      const advertised = endpoints ? (api ?? "multiple") : undefined;
      textModels.set(
        id,
        previous && advertised && previous !== advertised
          ? "multiple"
          : (advertised ?? previous),
      );
    }
    if (image && imageModels.size < MAX_MODELS) imageModels.add(id);
  }
  const textApis: Partial<Record<string, TextApi>> = Object.create(null);
  for (const [id, api] of textModels) {
    if (api && api !== "multiple") textApis[id] = api;
  }
  return {
    ok: true,
    textModels: [...textModels.keys()],
    imageModels: [...imageModels],
    textApis,
  };
}

/**
 * List the configured provider's available models. Never throws; fails closed to
 * a typed reason. Uses ONLY the injected `fetch` (auditable + offline-testable).
 */
export async function listProviderModels(
  config: ProviderConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ListProviderModelsResult> {
  // Model listing is direct-mode only; the proxy's /forward relay exposes no
  // discoverable models GET, so proxy configs fall back to the typed model id.
  if (config.transport.mode === "proxy") return { ok: false, reason: "unsupported" };

  const isOllama = config.kind === "ollama";
  // Ollama is keyless — NEVER attach auth (a stale config could carry an apiKey
  // that resolveTransport would otherwise turn into an Authorization header).
  const baseHeaders = isOllama ? {} : resolveTransport(config).headers;
  const reqHeaders: Record<string, string> = {
    ...baseHeaders,
    accept: "application/json",
    // Anthropic's browser path needs the explicit opt-in header the chat client sets.
    ...(config.kind === "anthropic" ? { "anthropic-dangerous-direct-browser-access": "true" } : {}),
  };
  const url = isOllama
    ? `${ollamaHost(config.baseUrl)}/api/tags`
    : // Anthropic returns 20 models a page unless asked for more.
      `${config.baseUrl.replace(/\/+$/, "")}/models${config.kind === "anthropic" ? "?limit=1000" : ""}`;

  let res: Response;
  try {
    // `redirect: "error"` keeps a misconfigured endpoint from bouncing the auth
    // header to an unexpected host.
    res = await fetchImpl(url, { headers: reqHeaders, redirect: "error" });
  } catch {
    return { ok: false, reason: "network" };
  }
  if (!res.ok)
    return res.status === 401 || res.status === 403
      ? { ok: false, reason: "unauthorized" }
      : { ok: false, reason: "server", status: res.status };

  // Reject a declared oversized body before parsing.
  const declared = Number(res.headers?.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    return { ok: false, reason: "malformed" };
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const catalog = asRecord(json);
  const entries = isOllama ? catalog?.models : catalog?.data;
  if (!Array.isArray(entries)) return { ok: false, reason: "malformed" };
  return modelChoices(entries, config.kind, asRecord(catalog?.svincolo)?.api_version === 1);
}

/** List the models usable by the document agent. */
export async function listModels(
  config: ProviderConfig,
  fetchImpl: typeof fetch,
): Promise<ListModelsResult> {
  const result = await listProviderModels(config, fetchImpl);
  return result.ok ? { ok: true, models: result.textModels } : result;
}
