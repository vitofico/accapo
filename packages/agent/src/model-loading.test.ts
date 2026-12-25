import { expect, it, vi } from "vitest";
import { createModelClient } from "./model-client.js";
import { FAKE_CONFIG } from "./testing/fakes.js";

const loading = vi.hoisted(() => ({
  started: vi.fn(),
  ready: vi.fn(),
  generateText: vi.fn(),
}));
vi.mock("./model-sdk.js", async () => {
  loading.started();
  await new Promise<void>((resolve) => {
    loading.ready.mockImplementation(resolve);
  });
  return { generateText: loading.generateText };
});

it("defers SDK loading and honours Stop during a slow first download", async () => {
  const client = createModelClient(FAKE_CONFIG);
  expect(client.cachedCapabilities?.()).toBeUndefined();
  expect(loading.started).not.toHaveBeenCalled();
  const controller = new AbortController();
  const turn = client.step({
    system: "test",
    messages: [],
    tools: [],
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(loading.started).toHaveBeenCalledOnce());
  controller.abort(new Error("stopped"));
  await expect(turn).rejects.toThrow("stopped");
  loading.ready();
  await vi.dynamicImportSettled();
  expect(loading.generateText).not.toHaveBeenCalled();
});
