/**
 * The default `LanguageModelClient`, backed by the Vercel AI SDK (ADR-0002).
 * This is the ADAPTER: only model-sdk.ts loads the runtime SDK in the agent
 * package, so the loop stays SDK-agnostic and testable with fakes.
 *
 * One `step()` = one `generateText` turn with the agent tools declared but NOT
 * executed by the SDK (no `execute`), so the SDK returns the model's text + tool
 * calls and our loop runs the tools. Providers are instantiated explicitly from
 * the `ProviderConfig` + resolved transport (direct vs proxy) — no hosted
 * gateway (docs/providers.md).
 */

import type { generateText, ModelMessage as AiSdkMessage, TextStreamPart, Tool, ToolSet } from "ai";
type Sdk = typeof import("./model-sdk.js");
import type {
  AgentToolName,
  ProviderCapabilities,
  ProviderConfig,
} from "@galley/shared";
import type {
  ContentPart,
  LanguageModelClient,
  ModelMessage,
  ModelStep,
  ModelTextDelta,
  ModelTurnInput,
  ToolSpec,
} from "./model.js";
import { messageText } from "./model.js";
import { modelDeadline } from "./model-deadline.js";
import { resolveTransport } from "./provider-transport.js";

/** A handle to an instantiated AI SDK language model (kept opaque). */
type LanguageModelV2 = Parameters<typeof generateText>[0]["model"];

/**
 * Map a multimodal `ContentPart[]` to the AI SDK's user content-part array
 * (`Array<TextPart | ImagePart>`, AI SDK v6). Text parts pass through; image
 * parts carry the data/URL plus the optional media type. A plain `string` never
 * reaches here — it stays a bare string so its emitted message is unchanged.
 */
function toAiUserContent(parts: ContentPart[]): unknown[] {
  return parts.map((part) => {
    if (part.type === "text") return { type: "text", text: part.text };
    return {
      type: "image",
      image: part.image,
      ...(part.mimeType ? { mediaType: part.mimeType } : {}),
    };
  });
}

/** Map our conversation to the AI SDK's ModelMessage[] (shapes verified by spike). */
function toAiMessages(messages: ModelMessage[]): AiSdkMessage[] {
  return messages.map((m): AiSdkMessage => {
    if (m.role === "user") {
      // String stays a bare string (byte-for-byte as before); parts map to the
      // AI SDK's multimodal content-part array.
      if (typeof m.content === "string")
        return { role: "user", content: m.content };
      return { role: "user", content: toAiUserContent(m.content) as never };
    }
    // Assistant text and tool-result values are plain text on the wire; derive a
    // string view (verbatim for the string case, so the emitted message is
    // unchanged) for the few callers that pass parts.
    const text = messageText(m.content);
    if (m.role === "assistant") {
      if (m.toolCalls && m.toolCalls.length > 0) {
        const parts: unknown[] = [];
        if (text) parts.push({ type: "text", text });
        for (const tc of m.toolCalls) {
          parts.push({
            type: "tool-call",
            toolCallId: tc.id,
            toolName: tc.name,
            // Arguments that were cut off are plain text, which providers refuse.
            input: tc.args && typeof tc.args === "object" ? tc.args : {},
          });
        }
        return { role: "assistant", content: parts as never };
      }
      return { role: "assistant", content: text };
    }
    // tool result
    return {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: m.toolCallId ?? "",
          toolName: m.toolName ?? "",
          output: { type: "text", value: text },
        },
      ] as never,
    };
  });
}

function toAiTools(specs: ToolSpec[], { tool, jsonSchema }: Sdk): Record<string, Tool> {
  const out: Record<string, Tool> = {};
  for (const spec of specs) {
    out[spec.name] = tool({
      description: spec.description,
      inputSchema: jsonSchema(spec.parameters),
    });
  }
  return out;
}

const probeCache = new Map<string, ProviderCapabilities>();
function usageCounts(usage: { inputTokens?: number | undefined; outputTokens?: number | undefined; totalTokens?: number | undefined }) {
  return { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, totalTokens: usage.totalTokens ?? ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)) };
}

/** A provider's own words for a failure. A stream can report one as an object or a string. */
function providerError(error: unknown): Error {
  const { message, statusCode } = (typeof error === "object" && error ? error : { message: error }) as { message?: unknown; statusCode?: number };
  const text = typeof message === "string" && message ? message : "The model provider reported an error.";
  return new Error(statusCode ? `${text} (HTTP ${statusCode})` : text);
}

/**
 * The text of a streamed answer. `textStream` drops an error part, so a refused
 * request would read as an empty answer and an interrupted one as a finished answer.
 */
async function* streamedText<TOOLS extends ToolSet>(parts: AsyncIterable<TextStreamPart<TOOLS>>, deadline: ReturnType<typeof modelDeadline>) {
  // A model may think before its first piece of output; from then on every part is activity.
  let started = false;
  for await (const part of parts) {
    if (part.type === "error") throw providerError(part.error);
    started ||= part.type === "text-delta" || part.type === "reasoning-delta" || part.type === "tool-input-delta";
    if (started) deadline.activity();
    if (part.type === "text-delta" && part.text) yield part.text;
  }
}

/** `streamedText` throws the error. The SDK default prints it with the whole request. */
const onError = () => {};

class AiSdkClient implements LanguageModelClient {
  private model?: LanguageModelV2;

  constructor(readonly config: ProviderConfig) {}

  private async load(signal: AbortSignal) {
    signal.throwIfAborted();
    // Module downloads cannot be cancelled. Stop waiting on user cancellation
    // or deadline expiry, and never start a request after either one.
    const sdk = await new Promise<Sdk>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      import("./model-sdk.js")
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", abort));
    });
    signal.throwIfAborted();
    this.model ??= createModel(this.config, sdk);
    return { sdk, model: this.model };
  }

  cachedCapabilities() {
    return probeCache.get(JSON.stringify(this.config));
  }

  private get providerOptions() {
    return usesOpenAIResponses(this.config)
      ? { openai: { store: false, reasoningEffort: "low" } }
      : {};
  }

  /**
   * The SDK allows a Claude model it does not know only 4096 tokens. It lowers this
   * value for the models it knows; the old ones it does not know refuse more.
   */
  private get outputLimit() {
    return this.config.kind === "anthropic" && !this.config.model.includes("claude-3")
      ? { maxOutputTokens: 32_000 }
      : {};
  }

  /**
   * A turn with tools may lead to another that repeats all of it, so Claude is asked
   * to keep it for five minutes: what is new costs a quarter more, a repeat a tenth.
   * A turn without tools has no next one, and other providers are sent no such mark.
   */
  private prompt({ system, messages: sent, tools }: ModelTurnInput) {
    const messages = toAiMessages(sent);
    if (this.config.kind !== "anthropic" || tools.length === 0) return { system, messages };
    const providerOptions = { anthropic: { cacheControl: { type: "ephemeral" } } };
    // On the last part, because the SDK joins tool messages and keeps only the parts' options.
    const content = messages.at(-1)?.content;
    const last = Array.isArray(content) ? content.at(-1) : undefined;
    if (last) Object.assign(last, { providerOptions });
    else if (content) messages.at(-1)!.providerOptions = providerOptions;
    return { system: { role: "system" as const, content: system, providerOptions }, messages };
  }

  async step(input: ModelTurnInput): Promise<ModelStep> {
    const deadline = modelDeadline(input.signal, this.config.modelTimeoutMs, this.config.modelIdleTimeoutMs);
    try {
      const { sdk, model } = await this.load(deadline.signal);
      const result = await sdk.generateText({ model, providerOptions: this.providerOptions,
        ...this.prompt(input), tools: toAiTools(input.tools, sdk),
        ...this.outputLimit, abortSignal: deadline.signal, maxRetries: 0 });
      deadline.check();
      return { text: result.text ?? "", toolCalls: result.toolCalls.map(tc => ({ id: tc.toolCallId, name: tc.toolName as AgentToolName, args: tc.input })),
        ...(result.finishReason === "length" ? { truncated: true } : {}), usage: usageCounts(result.usage) };
    } catch (error) { deadline.check(); throw error; }
    finally { deadline.dispose(); }
  }

  async *stepStream(input: ModelTurnInput): AsyncGenerator<ModelTextDelta, ModelStep, void> {
    const deadline = modelDeadline(input.signal, this.config.modelTimeoutMs, this.config.modelIdleTimeoutMs);
    try {
      const { sdk, model } = await this.load(deadline.signal);
      const result = sdk.streamText({ model, providerOptions: this.providerOptions,
        ...this.prompt(input), tools: toAiTools(input.tools, sdk),
        ...this.outputLimit, abortSignal: deadline.signal, maxRetries: 0, onError });
      for await (const text of streamedText(result.fullStream, deadline)) yield { type: "text-delta", text };
      const [text, toolCalls, usage, finishReason] = await Promise.all([result.text, result.toolCalls, result.usage, result.finishReason]);
      deadline.check();
      return { text: text ?? "", toolCalls: (toolCalls ?? []).map(tc => ({ id: tc.toolCallId, name: tc.toolName as AgentToolName, args: tc.input })),
        ...(finishReason === "length" ? { truncated: true } : {}), usage: usageCounts(usage) };
    } catch (error) { deadline.check(); throw error; }
    finally { deadline.dispose(); }
  }

  async probe(options: { capability?: "connection" | "streaming" | "tools" | "vision"; refresh?: boolean } = {}): Promise<ProviderCapabilities> {
    const capability = options.capability ?? "connection";
    const key = JSON.stringify(this.config);
    const previous = probeCache.get(key);
    if (!options.refresh && previous && (capability === "connection" || previous.verified?.[capability === "tools" ? "tools" : capability] !== "unknown")) return previous;
    const deadline = modelDeadline(undefined, Math.min(this.config.modelTimeoutMs ?? 30_000, 30_000), this.config.modelIdleTimeoutMs);
    const verified = { streaming: "unknown", tools: "unknown", vision: "unknown", ...previous?.verified } as NonNullable<ProviderCapabilities["verified"]>;
    try {
      const { sdk: { generateText, streamText, tool, jsonSchema }, model } =
        await this.load(deadline.signal);
      let passed = true;
      if (capability === "streaming") {
        const result = streamText({ model, providerOptions: this.providerOptions, messages: [{ role: "user", content: "Reply exactly OK" }], maxOutputTokens: 32, maxRetries: 0, abortSignal: deadline.signal, onError });
        passed = false;
        for await (const text of streamedText(result.fullStream, deadline)) passed ||= text !== "";
      } else {
        const result = await generateText({ model, providerOptions: this.providerOptions,
          messages: capability === "vision"
            ? [{ role: "user", content: [{ type: "text", text: "What color fills this image? Reply with only one basic color word." }, { type: "image", image: new URL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NMQ0AAAwDoPo33arYsQQMkB6LQCAQCAQCgUAg+BIMi1X0pjxKe0gAAAAASUVORK5CYII=") }] }]
            : [{ role: "user", content: capability === "tools" ? "Call the connection_check tool with ok:true." : "Reply OK" }],
          ...(capability === "tools" ? { tools: { connection_check: tool({ inputSchema: jsonSchema({ type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false }) }) }, toolChoice: { type: "tool" as const, toolName: "connection_check" } } : {}),
          maxOutputTokens: 64, maxRetries: 0, abortSignal: deadline.signal });
        if (capability === "tools") passed = result.toolCalls.some(call => call.toolName === "connection_check" && (call.input as { ok?: unknown }).ok === true);
        if (capability === "vision") passed = /^white[.!]?$/i.test(result.text.trim());
      }
      deadline.check();
      if (capability !== "connection") verified[capability] = passed ? "verified" : "unsupported";
      const result: ProviderCapabilities = { reachable: true, supportsStreaming: verified.streaming === "verified", supportsToolCalls: verified.tools === "verified", supportsImageInput: verified.vision === "verified", verified };
      if (probeCache.size >= 50) probeCache.delete(probeCache.keys().next().value!);
      probeCache.set(key, result);
      return result;
    } catch (error) {
      try { deadline.check(); } catch (timeout) { error = timeout; }
      if (capability !== "connection" && previous?.reachable) {
        verified[capability] = "unknown";
        const result = { ...previous, verified, supportsStreaming: verified.streaming === "verified", supportsToolCalls: verified.tools === "verified", supportsImageInput: verified.vision === "verified", error: classifyProbeError(error).error ?? "Capability test failed" };
        probeCache.set(key, result);
        return result;
      }
      return classifyProbeError(error);
    } finally { deadline.dispose(); }
  }

}

/** Turn a probe failure into actionable capabilities (CORS, auth, etc.). */
export function classifyProbeError(err: unknown): ProviderCapabilities {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  let hint = message;
  // Chrome, Safari and Firefox each word a failed request in their own way.
  if (/cors|failed to fetch|load failed|networkerror/.test(lower)) {
    hint =
      "Your browser could not reach the model endpoint. Check the URL or ask your administrator for connection details.";
  } else if (
    lower.includes("401") ||
    lower.includes("unauthorized") ||
    lower.includes("api key")
  ) {
    hint = "Unauthorized — check the API key.";
  } else if (lower.includes("404") || lower.includes("not found")) {
    hint = "Not found — check the base URL and model id.";
  }
  // A failed probe claims no capability — including image input.
  return {
    reachable: false,
    supportsStreaming: false,
    supportsToolCalls: false,
    supportsImageInput: false,
    error: hint,
  };
}

/**
 * Build a `LanguageModelClient` from a `ProviderConfig`. Adding a provider is a
 * new branch here + a `ProviderKind` entry + UI — the loop never changes.
 */
export function createModelClient(config: ProviderConfig): LanguageModelClient {
  // Capture the destination and credentials before the first asynchronous load.
  return new AiSdkClient({ ...config, transport: { ...config.transport } });
}

function createModel(
  config: ProviderConfig,
  { createOpenAI, createAnthropic, createOpenAICompatible }: Sdk,
): LanguageModelV2 {
  const { baseUrl, headers } = resolveTransport(config);

  if (usesOpenAIResponses(config)) {
    const openai = createOpenAI({
      baseURL: baseUrl,
      apiKey:
        config.transport.mode === "direct"
          ? (config.transport.apiKey ?? "")
          : "proxy-injected",
      headers,
    });
    return openai.responses(config.model);
  }

  if (config.kind === "anthropic") {
    const directKey =
      config.transport.mode === "direct" ? config.transport.apiKey : undefined;
    const anthropic = createAnthropic({
      baseURL: baseUrl,
      // proxy injects the key server-side; the placeholder is stripped by the proxy.
      apiKey: directKey ?? "proxy-injected",
      headers:
        config.transport.mode === "proxy"
          ? headers
          : { "anthropic-dangerous-direct-browser-access": "true" },
    });
    return anthropic(config.model);
  }

  // openai-compatible covers OpenAI itself, Ollama, and compatible servers.
  const provider = createOpenAICompatible({
    name: config.label || "galley",
    baseURL: baseUrl,
    headers,
  });
  return provider(config.model);
}

/**
 * GPT-6 tool calls use Responses; compatible servers retain their own protocol
 * unless the provider opts in with `responsesApi`.
 */
export function usesOpenAIResponses(config: ProviderConfig): boolean {
  if (config.kind !== "openai-compatible") return false;
  if (config.responsesApi) return true;
  if (!/^gpt-6(?:[.-]|$)/.test(config.model)) return false;
  if (config.transport.mode === "proxy")
    return config.transport.upstreamId === "openai";
  try {
    return new URL(config.baseUrl).hostname === "api.openai.com";
  } catch {
    return false;
  }
}
