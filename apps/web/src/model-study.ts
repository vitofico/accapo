import type { LanguageModelClient } from "@galley/agent";
import { changedProtectedText } from "./agent-review-policy.js";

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
    !date ||
    !Number.isFinite(Date.parse(date))
  )
    return null;
  return (input * Number(rateIn) + output * Number(rateOut)) / 1e6;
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
export async function study(
  model: LanguageModelClient,
  kind: number,
  signal: AbortSignal,
): Promise<StudyResult> {
  const item = exercises[kind];
  if (!item) throw new RangeError("Choose a reference exercise");
  const started = performance.now();
  const base = {
    model: model.config.model,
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
      ...(reply.usage ? { usage: reply.usage.totalTokens } : {}),
    };
  } catch {
    return {
      ...base,
      latency: Math.round(performance.now() - started),
      status: signal.aborted ? "Stopped" : "Inconclusive",
    };
  }
}
