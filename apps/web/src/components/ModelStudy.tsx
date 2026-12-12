import { useEffect, useRef, useState } from "react";
import type { LanguageModelClient } from "@galley/agent";
import {
  study,
  exercises,
  ratedCost,
  type StudyResult,
} from "../model-study.js";
import { formatUsage, type UsageEstimate } from "../cost-estimate.js";

export function ModelStudy({
  model,
  usage,
  chars,
  previous,
  restore,
}: {
  model: LanguageModelClient;
  usage: UsageEstimate;
  chars: number;
  previous?: string | undefined;
  restore: () => void;
}) {
  const [results, setResults] = useState<StudyResult[]>([]);
  return (
    <details>
      <summary>Model checks and cost · {model.config.model}</summary>
      <ModelCheck
        key={model.config.model}
        model={model}
        usage={usage}
        chars={chars}
        add={(item) => setResults((items) => [item, ...items].slice(0, 12))}
      />
      {previous && previous !== model.config.model && (
        <button type="button" onClick={restore}>
          Return to {previous}
        </button>
      )}
      {results.length > 0 && (
        <>
          <p>Recent comparisons in this tab</p>
          <ul>
            {results.map((r, i) => (
              <li key={i}>
                {r.model} · {r.task} · {r.status} · 1 call · {r.latency} ms ·{" "}
                {r.usage === undefined ? "usage unknown" : r.usage + " tokens"}
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => setResults([])}>
            Clear comparisons
          </button>
        </>
      )}
    </details>
  );
}
function ModelCheck({
  model,
  usage,
  chars,
  add,
}: {
  model: LanguageModelClient;
  usage: UsageEstimate;
  chars: number;
  add: (r: StudyResult) => void;
}) {
  const [inRate, setIn] = useState("");
  const [outRate, setOut] = useState("");
  const [date, setDate] = useState("");
  const [output, setOutput] = useState(1000);
  const [check, setCheck] = useState(() => {
    const capabilities = model.cachedCapabilities?.();
    if (capabilities?.verified?.tools === "verified") return "Verified";
    if (capabilities?.verified?.tools === "unsupported") return "Unsupported";
    return "Untested";
  });
  const [kind, choose] = useState(0);
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const dollars = (i: number, o: number) => {
    const price = ratedCost(i, o, inRate, outRate, date);
    return price === null ? "unknown" : "$" + price.toFixed(6);
  };
  return (
    <>
      <p role="status">Tool use · {check}</p>
      <p>
        Each test sends one synthetic request to this model. Charges may apply.
        No manuscript or history is included.
      </p>
      <button
        type="button"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            const result = await model.probe({
              capability: "tools",
              refresh: true,
            });
            setCheck(
              result.reachable && result.supportsToolCalls
                ? "Verified"
                : "Could not verify",
            );
          } catch {
            setCheck("Test failed");
          } finally {
            setPending(false);
          }
        }}
      >
        Test tool use
      </button>
      <details>
        <summary>Compare on a reference task</summary>
        <label>
          Exercise v1
          <select
            value={kind}
            onChange={(event) => choose(Number(event.target.value))}
          >
            {exercises.map((task, i) => (
              <option value={i} key={i}>
                {task.name}
              </option>
            ))}
          </select>
        </label>
        <pre>
          {exercises[kind]?.request}
          {"\n"}
          {exercises[kind]?.source}
        </pre>
        <p>
          One call per click, stopped after 20 seconds. Exact text comparison
          only. Switching models keeps results until you leave the file.
        </p>
        <button
          type="button"
          disabled={pending}
          onClick={async () => {
            const abort = new AbortController();
            controller.current = abort;
            const timer = setTimeout(() => abort.abort(), 20000);
            setPending(true);
            try {
              add(await study(model, kind, abort.signal));
            } finally {
              clearTimeout(timer);
              controller.current = null;
              setPending(false);
            }
          }}
        >
          Run one sample
        </button>
        {pending && controller.current && (
          <button type="button" onClick={() => controller.current?.abort()}>
            Stop sample
          </button>
        )}
      </details>
      <details>
        <summary>Estimate cost with my rates</summary>
        <p>USD per million tokens. Rates stay in this panel.</p>
        <label>
          Rate date
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label>
          Input rate
          <input
            type="number"
            min="0"
            step="any"
            value={inRate}
            onChange={(e) => setIn(e.target.value)}
          />
        </label>
        <label>
          Output rate
          <input
            type="number"
            min="0"
            step="any"
            value={outRate}
            onChange={(e) => setOut(e.target.value)}
          />
        </label>
        <label>
          Planned output tokens
          <input
            type="number"
            min="0"
            value={output}
            onChange={(e) => setOutput(Math.max(0, Number(e.target.value)))}
          />
        </label>
        <p>
          One turn with the selected context ·{" "}
          {dollars(Math.ceil(chars / 5), 0)} to{" "}
          {dollars(Math.ceil(chars / 3), output)}. Assumes 3–5 characters per
          token. Tool definitions, additional turns and other fees are unknown.
          This is not a spending limit.
        </p>
        {usage.totalTokens > 0 && (
          <p>
            Last meter at these rates · {formatUsage(usage)} ·{" "}
            {dollars(usage.promptTokens, usage.completionTokens)}
          </p>
        )}
      </details>
    </>
  );
}
