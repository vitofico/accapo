import type { LanguageModelClient } from "@galley/agent";
import { changedProtectedText } from "./agent-review-policy.js";
import type { UsageEstimate } from "./cost-estimate.js";

export function ratedCost(
  input: number,
  output: number,
  rateIn: string,
  rateOut: string,
  date: string,
) {
  if (
    ![rateIn, rateOut].every(
      (v) => v.trim() && Number.isFinite(Number(v)) && Number(v) >= 0,
    ) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    ![input, output].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    return null;
  const cost = (input * Number(rateIn) + output * Number(rateOut)) / 1e6;
  return Number.isFinite(cost) ? cost : null;
}

export type RunPlan = { chars: number; turns: number; output: number };

/** Lower scenario includes the selected context each turn. The upper scenario
 * also repeats all earlier replies in the prompt. No model or storage access. */
export function estimateRun(
  plan: RunPlan,
  usage: UsageEstimate,
  rateIn: string,
  rateOut: string,
  date: string,
) {
  const { chars, turns, output } = plan;
  const valid = [chars, turns, output].every((n) => Number.isSafeInteger(n) && n >= 0)
    && turns > 0;
  const cost = (i: number, o: number) => ratedCost(i, o, rateIn, rateOut, date);
  const low = valid ? cost(Math.ceil(chars / 5) * turns, 0) : null;
  const high = valid
    ? cost(Math.ceil(chars / 3) * turns + output * turns * (turns - 1) / 2, output * turns)
    : null;
  const actual = usage.totalTokens > 0 ? cost(usage.promptTokens, usage.completionTokens) : null;
  const position = actual === null || low === null || high === null ? "unknown"
    : actual < low ? "below" : actual > high ? "above" : "within";
  return { low, high, actual, position };
}

export const exercises = [
  {
    name: "Citation",
    request: "Replace @old with @new in this Typst line only.",
    source: "See @old.",
    expected: "See @new.",
  },
  {
    name: "Equation",
    request:
      "Replace The answer with Result. Leave the equation exactly intact.",
    source: "The answer is $10^(-3)$.",
    expected: "Result is $10^(-3)$.",
  },
  {
    name: "Syntax",
    request:
      "Close the unfinished Typst strong call with a right square bracket.",
    source: "#strong[Work",
    expected: "#strong[Work]",
  },
] as const;
export type StudyResult = {
  model: string;
  task: string;
  status: string;
  latency: number;
  usage?: number;
  calls: 1;
};

// Keep only generated setup numbers and fixed provider family names. Never
// retain the client, configuration, model identifier, endpoint or response.
const setups = new WeakMap<LanguageModelClient, string>();
let nextSetup = 1;
export function setupLabel(model: LanguageModelClient) {
  const existing = setups.get(model);
  if (existing) return existing;
  const family = model.config.kind === "anthropic" ? "Anthropic"
    : model.config.kind === "ollama" ? "Ollama"
    : model.config.kind === "openai-compatible" ? "OpenAI compatible" : "Provider";
  const label = family + " · setup " + nextSetup++;
  setups.set(model, label);
  return label;
}

// A browser module lives through panel and provider remounts in this tab.
// Reloading the document discards it. No storage or background requests.
let comparisons: readonly StudyResult[] = [];
let cleared = 0;
const listeners = new Set<() => void>();
export function recentStudies() { return comparisons; }
export function observeStudies(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function clearStudies() {
  cleared++;
  comparisons = [];
  listeners.forEach((notify) => notify());
}

export async function compareSample(
  model: LanguageModelClient, kind: number, signal: AbortSignal,
) {
  const generation = cleared;
  const result = await study(model, kind, signal);
  if (generation !== cleared) return;
  comparisons = [result, ...comparisons].slice(0, 12);
  listeners.forEach((notify) => notify());
}

export async function study(
  model: LanguageModelClient,
  kind: number,
  signal: AbortSignal,
): Promise<StudyResult> {
  const item = exercises[kind];
  if (!item) throw new RangeError("Choose a reference exercise");
  const started = performance.now();
  const base = {
    model: setupLabel(model),
    task: item.name + " v1",
    calls: 1 as const,
  };
  try {
    const reply = await model.step({
      system:
        "Return the corrected line only, without formatting or explanations.",
      messages: [{ role: "user", content: item.request + "\n" + item.source }],
      tools: [],
      signal,
    });
    const text = reply.text.trim();
    const changes = changedProtectedText(item.expected, text);
    return {
      ...base,
      latency: Math.round(performance.now() - started),
      status:
        !text || signal.aborted
          ? "Inconclusive"
          : text === item.expected
            ? "Exact match"
            : changes.length
              ? "Changed " + changes.join(", ")
              : "Different wording",
      ...(reply.usage && Number.isSafeInteger(reply.usage.totalTokens) && reply.usage.totalTokens >= 0
        ? { usage: reply.usage.totalTokens } : {}),
    };
  } catch {
    return {
      ...base,
      latency: Math.round(performance.now() - started),
      status: signal.aborted ? "Stopped" : "Inconclusive",
    };
  }
}
