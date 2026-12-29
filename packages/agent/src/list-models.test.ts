import { describe, it, expect } from "vitest";
import { listProviderModels } from "./list-models.js";
import type { ProviderConfig } from "@galley/shared";

function jsonFetch(body: unknown, ok = true, status = 200): typeof fetch {
  return (async () =>
    ({ ok, status, json: async () => body }) as unknown as Response) as unknown as typeof fetch;
}
const throwingFetch: typeof fetch = (async () => {
  throw new Error("network down");
}) as unknown as typeof fetch;

const OLLAMA: ProviderConfig = {
  kind: "ollama",
  label: "Ollama",
  baseUrl: "http://localhost:11434/v1",
  model: "llama3",
  isLocal: true,
  transport: { mode: "direct" },
};
const OPENAI: ProviderConfig = {
  kind: "openai-compatible",
  label: "OpenAI",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  isLocal: false,
  transport: { mode: "direct", apiKey: "sk-test" },
};
const ANTHROPIC: ProviderConfig = {
  kind: "anthropic",
  label: "Anthropic",
  baseUrl: "https://api.anthropic.com/v1",
  model: "claude-opus-4-8",
  isLocal: false,
  transport: { mode: "direct", apiKey: "sk-ant" },
};

describe("listProviderModels, by provider", () => {
  it("parses Ollama /api/tags (models[].name) and hits the host root (no /v1)", async () => {
    let calledUrl = "";
    const fetchImpl = (async (url: string) => {
      calledUrl = url;
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "llama3" }, { name: "qwen2" }] }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const r = await listProviderModels(OLLAMA, fetchImpl);
    expect(r).toMatchObject({ ok: true, textModels: ["llama3", "qwen2"] });
    expect(calledUrl).toBe("http://localhost:11434/api/tags");
  });

  it("parses an OpenAI-compatible /models (data[].id)", async () => {
    const r = await listProviderModels(OPENAI, jsonFetch({ object: "list", data: [{ id: "gpt-4o" }, { id: "gpt-4o-mini" }] }));
    expect(r).toMatchObject({ ok: true, textModels: ["gpt-4o", "gpt-4o-mini"] });
  });

  it("parses Anthropic /models (data[].id) and sends the version + browser-access headers", async () => {
    let sent: Record<string, string> = {};
    let requested = "";
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      requested = url;
      sent = init.headers;
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "claude-opus-4-8" }] }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const r = await listProviderModels(ANTHROPIC, fetchImpl);
    expect(r).toMatchObject({ ok: true, textModels: ["claude-opus-4-8"] });
    // A page holds 20 models unless asked for more.
    expect(requested).toMatch(/\/models\?limit=1000$/);
    expect(sent["x-api-key"]).toBe("sk-ant");
    expect(sent["anthropic-version"]).toBe("2023-06-01");
    expect(sent["anthropic-dangerous-direct-browser-access"]).toBe("true");
  });

  it("reports `unsupported` for proxy transport (the proxy has no models endpoint)", async () => {
    const proxied: ProviderConfig = {
      ...OPENAI,
      transport: { mode: "proxy", proxyUrl: "http://localhost:8080", upstreamId: "openai" },
    };
    const r = await listProviderModels(proxied, throwingFetch);
    expect(r).toEqual({ ok: false, reason: "unsupported" });
  });

  it("fails closed: network throw → network; 401/403 → unauthorized; other non-2xx → server; junk body → malformed", async () => {
    expect(await listProviderModels(OPENAI, throwingFetch)).toEqual({ ok: false, reason: "network" });
    for (const status of [401, 403])
      expect(await listProviderModels(OPENAI, jsonFetch({}, false, status))).toEqual({ ok: false, reason: "unauthorized" });
    expect(await listProviderModels(OPENAI, jsonFetch({}, false, 404))).toEqual({ ok: false, reason: "server", status: 404 });
    expect(await listProviderModels(OPENAI, jsonFetch({ nope: 1 }))).toEqual({ ok: false, reason: "malformed" });
  });

  it("never sends auth headers for Ollama, even if a stale config carries an apiKey", async () => {
    let sent: Record<string, string> = {};
    const fetchImpl = (async (_url: string, init: { headers: Record<string, string> }) => {
      sent = init.headers;
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ models: [{ name: "llama3" }] }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const stale: ProviderConfig = { ...OLLAMA, transport: { mode: "direct", apiKey: "leaked" } };
    await listProviderModels(stale, fetchImpl);
    expect(sent.authorization).toBeUndefined();
    expect(Object.values(sent).some((v) => v.includes("leaked"))).toBe(false);
  });

  it("rejects an oversized body up front via Content-Length", async () => {
    const fetchImpl = (async () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-length": "9999999" }),
        json: async () => ({ data: [{ id: "x" }] }),
      }) as unknown as Response) as unknown as typeof fetch;
    expect(await listProviderModels(OPENAI, fetchImpl)).toEqual({ ok: false, reason: "malformed" });
  });

  it("dedupes, drops non-strings/blank/over-long ids, and caps the list", async () => {
    const many = Array.from({ length: 600 }, (_, i) => ({ id: `m${i}` }));
    const r = await listProviderModels(OPENAI, jsonFetch({ data: [{ id: "a" }, { id: "a" }, { id: "" }, { id: 5 }, ...many] }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.textModels[0]).toBe("a");
      expect(r.textModels.filter((m) => m === "a")).toHaveLength(1);
      expect(r.textModels.length).toBeLessThanOrEqual(500);
    }
  });
});

describe("listProviderModels", () => {
  it("uses Svincolo's raw surfaces to discover each feature and its text API", async () => {
    const fetchImpl = jsonFetch({
      svincolo: { api_version: 1 },
      data: [
        { id: "local", surfaces: { chat: "raw" } },
        { id: "high", surfaces: { responses: "raw", chat: "managed" } },
        { id: "both", surfaces: { chat: "raw", responses: "raw", images: "raw" } },
        { id: "shared", surfaces: { images: "raw" } },
        { id: "shared", surfaces: { responses: "raw" } },
        { id: "shared", surfaces: { chat: "raw" } },
        { id: "cover", surfaces: { images: "raw" } },
        { id: "managed", surfaces: { chat: "managed" } },
        { id: "native", surfaces: { messages: "raw" } },
        { id: "embeddings", surfaces: { embeddings: "raw" } },
        { id: "audio", surfaces: { transcriptions: "raw" } },
        { id: "gpt-image-2", surfaces: { images: "unsupported" } },
        { id: "missing-surfaces" },
      ],
    });

    expect(await listProviderModels(OPENAI, fetchImpl)).toEqual({
      ok: true,
      textModels: ["local", "high", "both", "shared"],
      imageModels: ["both", "shared", "cover"],
      textApis: { local: "chat/completions", high: "responses" },
    });
  });

  it("honors advertised API paths without treating vision or editing as image generation", async () => {
    const fetchImpl = jsonFetch({
      data: [
        { id: "vision-model", supported_endpoints: ["/v1/chat/completions"] },
        { id: "custom-cover", supported_endpoints: ["images/generations"] },
        { id: "custom-edit", supported_endpoints: ["/v1/images/edits"] },
        { id: "custom-embedding", supported_endpoints: ["embeddings"] },
        { id: "custom-video", supported_endpoints: ["videos"] },
        { id: "custom-response", supported_endpoints: ["responses"] },
      ],
    });

    expect(await listProviderModels(OPENAI, fetchImpl)).toEqual({
      ok: true,
      textModels: ["vision-model", "custom-response"],
      imageModels: ["custom-cover"],
      textApis: { "vision-model": "chat/completions", "custom-response": "responses" },
    });
  });

  it("preserves metadata-free custom text ids and recognizes dedicated OpenAI models", async () => {
    const ids = [
      "custom-text",
      "gpt-4o-audio-preview",
      "gpt-image-custom",
      "gpt-image-2-2026-04-21",
      "gpt-image-2.6-flare",
      "chatgpt-image-latest",
      "dall-e-3",
      "text-embedding-3-small",
      "gpt-4o-transcribe-diarize",
      "gpt-realtime",
      "omni-moderation-latest",
    ];
    const fetchImpl = jsonFetch({ data: ids.map((id) => ({ id })) });

    expect(await listProviderModels(OPENAI, fetchImpl)).toEqual({
      ok: true,
      textModels: ["custom-text", "gpt-4o-audio-preview", "gpt-image-custom"],
      imageModels: ["gpt-image-2-2026-04-21", "gpt-image-2.6-flare", "chatgpt-image-latest", "dall-e-3"],
      textApis: {},
    });
  });

  it("keeps image generation out of Anthropic and Ollama catalogs", async () => {
    const entries = [
      { id: "native", surfaces: { messages: "raw", images: "raw" } },
      { id: "gpt-image-2" },
      { id: "ollama-chat", surfaces: { chat: "raw", images: "raw" } },
      { id: "nomic-embed-text:latest" },
      { id: "embeddinggemma-2:270m" },
      { id: "custom-embed", capabilities: ["embedding"] },
      { id: "custom-dual", capabilities: ["embedding", "completion"] },
    ];
    expect(await listProviderModels(ANTHROPIC, jsonFetch({ data: entries }))).toEqual({
      ok: true,
      textModels: ["native", "custom-dual"],
      imageModels: [],
      textApis: { native: "messages" },
    });
    const models = entries.map(({ id, ...entry }) => ({ name: id, ...entry }));
    expect(await listProviderModels(OLLAMA, jsonFetch({ models }))).toEqual({
      ok: true,
      textModels: ["ollama-chat", "custom-dual"],
      imageModels: [],
      textApis: { "ollama-chat": "chat/completions" },
    });
  });

  it("discovers image models even when the text picker reaches its cap", async () => {
    const data = [
      ...Array.from({ length: 600 }, (_, i) => ({ id: `text${i}` })),
      { id: "gpt-image-2" },
      { id: " gpt-image-2 " },
    ];
    const result = await listProviderModels(OPENAI, jsonFetch({ data }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.textModels).toHaveLength(500);
      expect(result.imageModels).toEqual(["gpt-image-2"]);
    }
  });

  it("looks up API hints only for advertised model IDs", async () => {
    const result = await listProviderModels(OPENAI, jsonFetch({
      data: [
        { id: "constructor" },
        { id: "__proto__", supported_endpoints: ["/v1/responses"] },
      ],
    }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.textModels).toEqual(["constructor", "__proto__"]);
      expect(result.textApis.constructor).toBeUndefined();
      expect(result.textApis.__proto__).toBe("responses");
    }
  });
});
