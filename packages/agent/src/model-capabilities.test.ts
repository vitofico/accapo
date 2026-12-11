import { beforeEach, describe, expect, it, vi } from "vitest";
const sdk = vi.hoisted(() => ({ generate: vi.fn(), stream: vi.fn() }));
vi.mock("ai", () => ({
  generateText: sdk.generate,
  streamText: sdk.stream,
  jsonSchema: (value: unknown) => value,
  tool: (value: unknown) => value,
}));
import { createModelClient } from "./model-client.js";
import { modelDeadline } from "./model-deadline.js";
import { FAKE_CONFIG } from "./testing/fakes.js";
let sequence = 0;
const model = () =>
  createModelClient({ ...FAKE_CONFIG, model: `capability-${sequence++}` });
beforeEach(() => {
  vi.useRealTimers();
  sdk.generate.mockReset();
  sdk.stream.mockReset();
  sdk.generate.mockResolvedValue({
    text: "OK",
    toolCalls: [],
    usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
  });
});

describe("measured model capabilities", () => {
  it("keeps tools and vision unknown after a connectivity response", async () => {
    const client = model();
    const result = await client.probe();
    expect(result).toMatchObject({
      reachable: true,
      supportsToolCalls: false,
      supportsImageInput: false,
      verified: { tools: "unknown", vision: "unknown", streaming: "unknown" },
    });
    await client.probe();
    expect(sdk.generate).toHaveBeenCalledOnce();
  });
  it("does not pass a forced-tool test when a text-only model ignores the tool", async () => {
    const result = await model().probe({ capability: "tools" });
    expect(result.verified?.tools).toBe("unsupported");
    expect(result.supportsToolCalls).toBe(false);
    expect(sdk.generate.mock.calls[0]![0].toolChoice).toEqual({
      type: "tool",
      toolName: "connection_check",
    });
  });
  it("verifies a real matching tool invocation and retains provider accounting", async () => {
    sdk.generate.mockResolvedValue({
      text: "",
      toolCalls: [
        { toolName: "connection_check", toolCallId: "1", input: { ok: true } },
      ],
      usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
    });
    const client = model();
    expect(
      (await client.probe({ capability: "tools" })).supportsToolCalls,
    ).toBe(true);
    const step = await client.step({ system: "s", messages: [], tools: [] });
    expect(step.usage).toEqual({
      inputTokens: 5,
      outputTokens: 7,
      totalTokens: 12,
    });
    expect(
      sdk.generate.mock.calls.every((call) => call[0].maxRetries === 0),
    ).toBe(true);
  });
  it("distinguishes total and post-token idle deadlines and cleans timers", async () => {
    vi.useFakeTimers();
    const total = modelDeadline(undefined, 20, 10);
    await vi.advanceTimersByTimeAsync(20);
    expect(() => total.check()).toThrow("total timeout");
    total.dispose();
    const idle = modelDeadline(undefined, 100, 10);
    idle.activity();
    await vi.advanceTimersByTimeAsync(10);
    expect(() => idle.check()).toThrow("idle timeout");
    idle.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("keeps vision unknown until an explicit image request succeeds", async () => {
  const client = model();
  expect((await client.probe()).verified?.vision).toBe("unknown");
  sdk.generate.mockResolvedValue({
    text: "WHITE",
    toolCalls: [],
    usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 },
  });
  const result = await client.probe({ capability: "vision" });
  expect(result.supportsImageInput).toBe(true);
  expect(result.verified?.vision).toBe("verified");
  const request = sdk.generate.mock.calls.at(-1)![0];
  expect(
    request.messages[0].content.some(
      (part: { type: string }) => part.type === "image",
    ),
  ).toBe(true);
});
