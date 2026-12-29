import { afterEach, describe, it, expect, vi } from "vitest";
import { createServer, type Server, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProviderConfig } from "@galley/shared";
import type { ModelMessage, ModelTurnInput, ToolSpec } from "./model.js";
import { AGENT_TOOLS } from "./tools.js";
import { classifyProbeError, createModelClient } from "./model-client.js";

interface OpenAIMessage {
  role: string;
  content: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
}
function chatCompletion(message: OpenAIMessage, finish: string) {
  return {
    id: "x",
    object: "chat.completion",
    created: 0,
    model: "mock",
    choices: [{ index: 0, finish_reason: finish, message }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

interface Mock {
  url: string;
  lastHeaders: () => IncomingMessage["headers"];
  close: () => Promise<void>;
}
function startMock(respond: (body: unknown) => unknown): Promise<Mock> {
  let headers: IncomingMessage["headers"] = {};
  return new Promise((resolve) => {
    const server: Server = createServer((req, res) => {
      headers = req.headers;
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(respond(raw ? JSON.parse(raw) : {})));
      });
    });
    server.listen(0, () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://localhost:${port}/v1`,
        lastHeaders: () => headers,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function directConfig(baseUrl: string): ProviderConfig {
  return {
    kind: "openai-compatible",
    label: "Mock",
    baseUrl,
    model: "mock-model",
    isLocal: false,
    transport: { mode: "direct", apiKey: "sk-test" },
  };
}

describe("AiSdkClient.step (openai-compatible, mocked)", () => {
  it("returns assistant text + tool calls", async () => {
    const mock = await startMock(() =>
      chatCompletion(
        {
          role: "assistant",
          content: "editing now",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "propose_edit", arguments: JSON.stringify({ edits: [{ search: "a", replace: "b" }] }) },
            },
          ],
        },
        "tool_calls",
      ),
    );
    try {
      const client = createModelClient(directConfig(mock.url));
      const step = await client.step({
        system: "you edit typst",
        messages: [{ role: "user", content: "edit it" }],
        tools: AGENT_TOOLS,
      });
      expect(step.text).toBe("editing now");
      expect(step.toolCalls).toHaveLength(1);
      expect(step.toolCalls[0]).toMatchObject({ name: "propose_edit", id: "call_1" });
      expect(step.toolCalls[0]!.args).toEqual({ edits: [{ search: "a", replace: "b" }] });
      // The client sent the Bearer key (direct mode).
      expect(mock.lastHeaders().authorization).toBe("Bearer sk-test");
    } finally {
      await mock.close();
    }
  });

  it("maps a full tool-using conversation back without error", async () => {
    const mock = await startMock(() => chatCompletion({ role: "assistant", content: "done" }, "stop"));
    try {
      const client = createModelClient(directConfig(mock.url));
      const step = await client.step({
        system: "s",
        messages: [
          { role: "user", content: "edit it" },
          { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "propose_edit", args: { edits: [] } }] },
          { role: "tool", content: "compiled clean", toolCallId: "c1", toolName: "propose_edit" },
        ],
        tools: AGENT_TOOLS,
      });
      expect(step.text).toBe("done");
      expect(step.toolCalls).toHaveLength(0);
    } finally {
      await mock.close();
    }
  });
});

describe("AiSdkClient.step — content mapping (openai-compatible, mocked)", () => {
  /** Capture the outgoing chat-completions request body for assertions. */
  function startBodyMock(): Promise<Mock & { lastBody: () => any }> {
    let body: unknown = undefined;
    return startMock((b) => {
      body = b;
      return chatCompletion({ role: "assistant", content: "ok" }, "stop");
    }).then((m) => ({ ...m, lastBody: () => body as any }));
  }

  it("string content maps byte-for-byte to a bare string user message", async () => {
    const mock = await startBodyMock();
    try {
      const client = createModelClient(directConfig(mock.url));
      await client.step({
        system: "s",
        messages: [{ role: "user", content: "edit it" }],
        tools: AGENT_TOOLS,
      });
      const userMsg = mock.lastBody().messages.find((m: any) => m.role === "user");
      // A plain string stays a bare string (NOT wrapped into a parts array).
      expect(typeof userMsg.content).toBe("string");
      expect(userMsg.content).toBe("edit it");
    } finally {
      await mock.close();
    }
  });

  it("a text+image ContentPart[] maps to the AI SDK's multimodal content parts", async () => {
    const mock = await startBodyMock();
    try {
      const client = createModelClient(directConfig(mock.url));
      await client.step({
        system: "s",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "describe this figure" },
              {
                type: "image",
                image: "data:image/png;base64,iVBORw0KGgo=",
                mimeType: "image/png",
              },
            ],
          },
        ],
        tools: AGENT_TOOLS,
      });
      const userMsg = mock.lastBody().messages.find((m: any) => m.role === "user");
      // Multimodal: content is an array, not a bare string.
      expect(Array.isArray(userMsg.content)).toBe(true);
      const text = userMsg.content.find((p: any) => p.type === "text");
      const image = userMsg.content.find((p: any) => p.type === "image_url");
      expect(text).toMatchObject({ type: "text", text: "describe this figure" });
      // The image part rode through as an image_url carrying the data URL.
      expect(image).toBeTruthy();
      expect(image.image_url.url).toContain("data:image/png;base64,");
    } finally {
      await mock.close();
    }
  });
});

describe("AiSdkClient — proxy transport", () => {
  it("targets /forward with the upstream selector and no client key", async () => {
    const mock = await startMock(() => chatCompletion({ role: "assistant", content: "ok" }, "stop"));
    try {
      const base = mock.url.replace(/\/v1$/, ""); // proxy root
      const config: ProviderConfig = {
        kind: "openai-compatible",
        label: "Proxied",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o",
        isLocal: false,
        transport: { mode: "proxy", proxyUrl: base, upstreamId: "openai" },
      };
      const client = createModelClient(config);
      await client.step({ system: "s", messages: [{ role: "user", content: "go" }], tools: AGENT_TOOLS });
      expect(mock.lastHeaders()["x-galley-upstream"]).toBe("openai");
      expect(mock.lastHeaders().authorization).toBeUndefined();
    } finally {
      await mock.close();
    }
  });
});

describe("AiSdkClient.step (anthropic, mocked)", () => {
  it("parses tool_use blocks and sends the anthropic auth + browser-access headers", async () => {
    const mock = await startMock(() => ({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-x",
      content: [
        { type: "text", text: "editing" },
        {
          type: "tool_use",
          id: "tu_1",
          name: "propose_edit",
          input: { edits: [{ search: "a", replace: "b" }] },
        },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 1, output_tokens: 1 },
    }));
    try {
      const config: ProviderConfig = {
        kind: "anthropic",
        label: "Claude",
        baseUrl: mock.url,
        model: "claude-x",
        isLocal: false,
        transport: { mode: "direct", apiKey: "sk-ant-test" },
      };
      const step = await createModelClient(config).step({
        system: "s",
        messages: [{ role: "user", content: "edit it" }],
        tools: AGENT_TOOLS,
      });
      expect(step.text).toBe("editing");
      expect(step.toolCalls[0]).toMatchObject({ name: "propose_edit" });
      expect(step.toolCalls[0]!.args).toEqual({ edits: [{ search: "a", replace: "b" }] });
      expect(mock.lastHeaders()["x-api-key"]).toBe("sk-ant-test");
      expect(mock.lastHeaders()["anthropic-dangerous-direct-browser-access"]).toBe("true");
    } finally {
      await mock.close();
    }
  });
});

/** Start a mock that streams an OpenAI-compatible chat-completion SSE response. */
function startStreamMock(chunks: unknown[]): Promise<Mock> {
  let headers: IncomingMessage["headers"] = {};
  return new Promise((resolve) => {
    const server: Server = createServer((req, res) => {
      headers = req.headers;
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        res.setHeader("content-type", "text/event-stream");
        for (const chunk of chunks) {
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    server.listen(0, () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://localhost:${port}/v1`,
        lastHeaders: () => headers,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function streamChunk(delta: Record<string, unknown>, finish: string | null = null) {
  return {
    id: "x",
    object: "chat.completion.chunk",
    created: 0,
    model: "mock",
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}

describe("AiSdkClient.stepStream (openai-compatible, mocked SSE)", () => {
  it("yields incremental text deltas then returns the settled step", async () => {
    const mock = await startStreamMock([
      streamChunk({ role: "assistant", content: "" }),
      streamChunk({ content: "Hello" }),
      streamChunk({ content: ", " }),
      streamChunk({ content: "world" }),
      streamChunk({}, "stop"),
    ]);
    try {
      const client = createModelClient(directConfig(mock.url));
      expect(typeof client.stepStream).toBe("function");
      const stream = client.stepStream!({
        system: "s",
        messages: [{ role: "user", content: "hi" }],
        tools: AGENT_TOOLS,
      });
      const deltas: string[] = [];
      let next = await stream.next();
      while (!next.done) {
        expect(next.value.type).toBe("text-delta");
        deltas.push(next.value.text);
        next = await stream.next();
      }
      // Streamed in pieces (more than one delta), reassembling to the full text.
      expect(deltas.length).toBeGreaterThan(1);
      expect(deltas.join("")).toBe("Hello, world");
      // The generator's RETURN value is the same ModelStep shape as `step`.
      expect(next.value.text).toBe("Hello, world");
      expect(next.value.toolCalls).toEqual([]);
    } finally {
      await mock.close();
    }
  });
});

describe("AiSdkClient.probe", () => {
  it("reports reachable on success", async () => {
    const mock = await startMock(() => chatCompletion({ role: "assistant", content: "pong" }, "stop"));
    try {
      const caps = await createModelClient(directConfig(mock.url)).probe();
      expect(caps).toMatchObject({ reachable: true, supportsToolCalls: false, verified: { tools: "unknown", streaming: "unknown", vision: "unknown" } });
      // Reachability alone is not evidence that the selected model accepts images.
      expect(caps.supportsImageInput).toBe(false);
    } finally {
      await mock.close();
    }
  });

  it("reports unreachable with an error when the endpoint is down", async () => {
    // Nothing listening on this port.
    const caps = await createModelClient(directConfig("http://localhost:1/v1")).probe();
    expect(caps.reachable).toBe(false);
    expect(caps.error).toBeTruthy();
    // A failed probe claims no capability — including image input.
    expect(caps.supportsImageInput).toBe(false);
  });
});

describe("classifyProbeError", () => {
  it("maps common failures to actionable hints", () => {
    expect(classifyProbeError(new Error("401 Unauthorized")).error).toMatch(/api key/i);
    expect(classifyProbeError(new Error("Failed to fetch")).error).toContain("Check the URL");
    expect(classifyProbeError(new Error("404 Not Found")).error).toMatch(/base url|model/i);
  });

  it("explains an unreachable endpoint in the words of every browser", () => {
    const hint = classifyProbeError(new TypeError("Failed to fetch")).error;
    expect(hint).toContain("could not reach the model endpoint");
    for (const message of ["Load failed", "NetworkError when attempting to fetch resource."])
      expect(classifyProbeError(new TypeError(message)).error).toBe(hint);
  });

  it("claims no capabilities on failure, including image input", () => {
    const caps = classifyProbeError(new Error("boom"));
    expect(caps).toMatchObject({
      reachable: false,
      supportsStreaming: false,
      supportsToolCalls: false,
      supportsImageInput: false,
    });
  });
});

describe("AiSdkClient — a reply that fails or is cut", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Answer every request with `parts` as server-sent events, `gap` ms apart. */
  function stubStream(parts: unknown[], gap = 0) {
    vi.stubGlobal("fetch", async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        async start(controller) {
          for (const part of parts) {
            if (gap) await new Promise((resolve) => setTimeout(resolve, gap));
            const { type } = part as { type?: string };
            controller.enqueue(encoder.encode(`${type ? `event: ${type}\n` : ""}data: ${JSON.stringify(part)}\n\n`));
          }
          controller.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
  }
  const input = { system: "s", messages: [{ role: "user" as const, content: "SECRET" }], tools: AGENT_TOOLS };
  const anthropic = (model: string): ProviderConfig => ({
    ...directConfig("https://api.example.test/v1"),
    kind: "anthropic",
    model,
  });
  async function stream(config: ProviderConfig, turn: ModelTurnInput = input) {
    const run = createModelClient(config).stepStream!(turn);
    let next = await run.next();
    while (!next.done) next = await run.next();
    return next.value;
  }
  const messageStart = {
    type: "message_start",
    message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } },
  };
  const partialText = [
    messageStart,
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Half an ans" } },
  ];

  it("rejects with the provider's message and prints nothing", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () =>
      Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 }),
    );
    const config = anthropic("claude-haiku-5-5");
    await expect(stream(config)).rejects.toThrow("invalid x-api-key (HTTP 401)");
    const probed = await createModelClient(config).probe({ capability: "streaming" });
    expect(probed.error).toMatch(/Unauthorized/);
    expect(printed).not.toHaveBeenCalled();
  });

  it("rejects when the provider fails after some text", async () => {
    stubStream([...partialText, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]);
    await expect(stream(anthropic("claude-haiku-5-5"))).rejects.toThrow("Overloaded");
  });

  it("keeps a failed streaming test open instead of calling streaming unsupported", async () => {
    const client = createModelClient(anthropic("claude-probe-test"));
    vi.stubGlobal("fetch", async () =>
      Response.json({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }),
    );
    expect((await client.probe()).reachable).toBe(true);
    vi.stubGlobal("fetch", async () =>
      Response.json({ type: "error", error: { type: "rate_limit_error", message: "Slow down" } }, { status: 429 }),
    );
    expect(await client.probe({ capability: "streaming" })).toMatchObject({
      verified: { streaming: "unknown" },
      error: "Slow down (HTTP 429)",
    });
  });

  it("marks a reply cut at the output limit, and sends its broken call back as an object", async () => {
    stubStream([
      ...partialText,
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t", name: "propose_edit", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"edits":[{"sea' } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "max_tokens", stop_sequence: null }, usage: { output_tokens: 9 } },
      { type: "message_stop" },
    ]);
    const step = await stream(anthropic("claude-haiku-5-5"));
    expect(step).toMatchObject({ text: "Half an ans", truncated: true });
    expect(step.toolCalls[0]!.args).toBe('{"edits":[{"sea');

    let body: { messages: { content: { type: string; input?: unknown }[] }[] } | undefined;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return Response.json({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "ok" }], stop_reason: "max_tokens", usage: { input_tokens: 1, output_tokens: 1 } });
    });
    const next = await createModelClient(anthropic("claude-haiku-5-5")).step({
      ...input,
      messages: [
        ...input.messages,
        { role: "assistant", content: step.text, toolCalls: step.toolCalls },
        { role: "tool", content: "again", toolCallId: "t", toolName: "propose_edit" },
      ],
    });
    expect(body!.messages[1]!.content.find((part) => part.type === "tool_use")!.input).toEqual({});
    expect(next.truncated).toBe(true);
  });

  it("asks an unknown Claude model for more than the SDK's 4096 tokens", async () => {
    const sent: number[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).max_tokens);
      return Response.json({ error: { message: "stop" } }, { status: 400 });
    });
    for (const model of ["claude-haiku-5-5", "claude-3-haiku-20240307", "claude-3-5-sonnet-latest"]) {
      await expect(createModelClient(anthropic(model)).step(input)).rejects.toThrow();
      await expect(stream(anthropic(model))).rejects.toThrow();
    }
    expect(sent).toEqual([32_000, 32_000, 4096, 4096, 4096, 4096]);
  });

  it("asks Claude, and no one else, to keep the repeated part of a turn with tools", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(String(init.body));
      return Response.json({ error: { message: "stop" } }, { status: 400 });
    });
    const tools: ToolSpec[] = [{ name: "propose_edit", description: "Edit.", parameters: { type: "object", properties: {} } }];
    const turns: ModelMessage[][] = [
      [{ role: "user", content: "Fix it" }],
      [
        { role: "user", content: "Fix it" },
        { role: "assistant", content: "Reading", toolCalls: [{ id: "t", name: "propose_edit", args: {} }] },
        { role: "tool", content: "done", toolCallId: "t", toolName: "propose_edit" },
      ],
      [
        { role: "user", content: "Fix it" },
        { role: "assistant", content: "", toolCalls: ["t", "u"].map((id) => ({ id, name: "propose_edit", args: {} })) },
        { role: "tool", content: "first", toolCallId: "t", toolName: "propose_edit" },
        { role: "tool", content: "done", toolCallId: "u", toolName: "propose_edit" },
      ],
    ];
    const bodies = async (config: ProviderConfig, tools: ToolSpec[]) => {
      sent.length = 0;
      for (const messages of turns) {
        await expect(createModelClient(config).step({ system: "Rules", messages, tools })).rejects.toThrow();
        await expect(stream(config, { system: "Rules", messages, tools })).rejects.toThrow();
      }
      return [...sent];
    };
    const mark = { cache_control: { type: "ephemeral" } };
    for (const [i, body] of (await bodies(anthropic("claude-haiku-5-5"), tools)).entries()) {
      const { system, messages, tools: offered } = JSON.parse(body);
      expect(system).toEqual([{ type: "text", text: "Rules", ...mark }]);
      expect(messages.at(-1).content.at(-1)).toMatchObject(i < 2 ? { type: "text", text: "Fix it", ...mark } : { type: "tool_result", content: "done", ...mark });
      expect(body.split("cache_control")).toHaveLength(3); // two marks in all
      expect(offered).toHaveLength(1);
    }
    expect((await bodies(anthropic("claude-haiku-5-5"), [])).join()).not.toContain("cache_control");
    expect((await bodies(directConfig("https://api.example.test/v1"), tools)).join()).not.toContain("cache");
  });

  it("does not call a long tool call idle", async () => {
    const call = (args: string) =>
      streamChunk({ tool_calls: [{ index: 0, id: "t", type: "function", function: { name: "propose_edit", arguments: args } }] });
    stubStream(
      [streamChunk({ role: "assistant", content: "Working" }), call('{"edits":['), ...Array.from({ length: 10 }, () => call(" ")), call("]}"), streamChunk({}, "tool_calls")],
      40,
    );
    const step = await stream({ ...directConfig("https://api.example.test/v1"), modelIdleTimeoutMs: 300 });
    expect(step.toolCalls[0]).toMatchObject({ name: "propose_edit", args: { edits: [] } });
  });
});
