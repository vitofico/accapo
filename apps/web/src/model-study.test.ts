import { afterEach, expect, it, vi } from "vitest";
import type { LanguageModelClient } from "@galley/agent";
import { clearStudies, compareSample, estimateRun, exercises, recentStudies, setupLabel } from "./model-study.js";

afterEach(clearStudies);

it("estimates repeated context and reply history, reconciles metered tokens and keeps unknown prices unknown", () => {
  const plan = { chars: 300, turns: 3, output: 100 };
  const usage = { promptTokens: 450, completionTokens: 150, totalTokens: 600, reported: true };
  const rates = ["2", "4", "2026-01-01"] as const;
  expect(estimateRun(plan, usage, ...rates)).toEqual({
    low: 0.00036, high: 0.0024, actual: 0.0015, position: "within",
  });
  const smaller = estimateRun({ ...plan, chars: 30, turns: 1 }, usage, ...rates);
  expect(smaller).toMatchObject({ low: 0.000012, high: 0.00042, position: "above" });
  expect(estimateRun(plan, usage, "", "4", rates[2])).toEqual({
    low: null, high: null, actual: null, position: "unknown",
  });
  expect(estimateRun(plan, usage, "2", "4", "2026-02-31").high).toBeNull();
  expect(estimateRun(plan, { ...usage, totalTokens: 0 }, ...rates).actual).toBeNull();
});

it("compares separate opt-in clients with identical model names and keeps only safe results", async () => {
  const fake = (text: string, report: boolean) => ({
    config: {
      kind: "ollama", model: "private-name", label: "private-author",
      baseUrl: "https://private.invalid", transport: { mode: "direct", apiKey: "private-key" },
    },
    step: vi.fn(async () => ({
      text, toolCalls: [], ...(report ? { usage: { inputTokens: 14, outputTokens: 3, totalTokens: 17 } } : {}),
    })),
    probe: vi.fn(),
  } as unknown as LanguageModelClient);
  const a = fake(exercises[1].expected, true), b = fake("private answer $10^(-2)$", false);
  const unused = fake("private", false);
  const signal = new AbortController().signal;
  setupLabel(unused);
  expect(recentStudies()).toHaveLength(0);
  await compareSample(a, 1, signal);
  expect(b.step).not.toHaveBeenCalled();
  await compareSample(b, 1, signal);
  await compareSample(a, 1, signal);
  expect(a.step).toHaveBeenCalledTimes(2);
  expect(b.step).toHaveBeenCalledTimes(1);
  expect(unused.step).not.toHaveBeenCalled();
  expect(unused.probe).not.toHaveBeenCalled();
  const rows = recentStudies();
  expect(rows[0]?.model).not.toBe(rows[1]?.model);
  expect(rows[0]?.model).toBe(rows[2]?.model);
  expect(rows[0]).toMatchObject({ usage: 17, calls: 1, task: "Equation v1", status: "Exact match" });
  expect(rows[1]?.status).toContain("Changed equations");
  expect(rows[1]?.usage).toBeUndefined();
  expect(rows.every(r => r.latency >= 0)).toBe(true);
  expect(JSON.stringify(rows)).not.toMatch(/private|https|10\^/);
  expect(vi.mocked(a.step).mock.calls[0]).toEqual(vi.mocked(b.step).mock.calls[0]);
  const late = compareSample(b, 1, signal);
  clearStudies();
  await late;
  expect(recentStudies()).toHaveLength(0);
});
