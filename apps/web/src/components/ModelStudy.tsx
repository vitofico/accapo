import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LanguageModelClient } from "@galley/agent";
import {
  compareSample,
  clearStudies,
  recentStudies,
  observeStudies,
  setupLabel,
  exercises,
  estimateRun,
  type RunPlan,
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
  const results = useSyncExternalStore(observeStudies, recentStudies, recentStudies);
  const label = setupLabel(model);
  return (
    <details>
      <summary>Model checks and cost · {label}</summary>
      <ModelCheck
        key={label}
        model={model}
        usage={usage}
        chars={chars}
      />
      {previous && previous !== model.config.model && (
        <button type="button" onClick={restore}>
          Return to previous model
        </button>
      )}
      {results.length > 0 && (
        <>
          <p>Recent comparisons in this tab ({results.length}/12)</p>
          <ul>
            {results.map((r, i) => (
              <li key={i}>
                {r.model} · {r.task} · {r.status} · 1 call · {r.latency} ms ·{" "}
                {r.usage === undefined ? "usage unknown" : r.usage + " tokens"}
              </li>
            ))}
          </ul>
          <button type="button" onClick={clearStudies}>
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
}: {
  model: LanguageModelClient;
  usage: UsageEstimate;
  chars: number;
}) {
  const [inRate, setIn] = useState("");
  const [outRate, setOut] = useState("");
  const [date, setDate] = useState("");
  const [output, setOutput] = useState(1000);
  const [turns, setTurns] = useState(1);
  const [saved, setSaved] = useState<RunPlan | null>(null);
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
  const dollars = (price: number | null) => price === null ? "unknown" : "$" + price.toFixed(6);
  const plan = { chars, turns, output };
  const current = estimateRun(plan, usage, inRate, outRate, date);
  const comparison = saved ? estimateRun(saved, usage, inRate, outRate, date) : current;
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const missing = [!inRate && "input rate", !outRate && "output rate", !date && "rate date"].filter(Boolean);
  const inputHigh = estimateRun(plan, usage, inRate, "0", date).high;
  const outputHigh = estimateRun(plan, usage, "0", outRate, date).high;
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
        {pending && !controller.current ? "Testing tool use…" : "Test tool use"}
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
          One call to {setupLabel(model)} per click, stopped after 20 seconds.
          Exact text comparison only. To compare, configure another provider
          and run the same exercise again. Each configuration gets a setup
          number. The last 12 results stay in this tab until cleared or reloaded.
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
              await compareSample(model, kind, abort.signal);
            } finally {
              clearTimeout(timer);
              controller.current = null;
              setPending(false);
            }
          }}
        >
          {pending && controller.current ? "Running sample…" : "Run one sample"}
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
        <button type="button" onClick={() => setDate(today)}>Use today’s date</button>
        <label>
          Input rate
          <input
            type="number"
            min="0"
            step="any"
            aria-invalid={Number(inRate) < 0}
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
            aria-invalid={Number(outRate) < 0}
            value={outRate}
            onChange={(e) => setOut(e.target.value)}
          />
        </label>
        <label>
          Planned turns
          <input
            type="number"
            min="1"
            step="1"
            value={turns}
            onChange={(e) => setTurns(Math.max(1, Math.floor(Number(e.target.value))))}
          />
        </label>
        <label>
          Planned output tokens per turn
          <input
            type="number"
            min="0"
            value={output}
            onChange={(e) => setOutput(Math.max(0, Math.floor(Number(e.target.value))))}
          />
        </label>
        <button type="button" onClick={() => {
          setIn(""); setOut(""); setDate(""); setTurns(1); setOutput(1000);
        }}>Reset estimate inputs</button>
        {date > today && <p role="status">This rate date is in the future. Verify the rates before relying on the estimate.</p>}
        {Number(inRate) < 0 || Number(outRate) < 0
          ? <p role="alert">Rates must be zero or higher.</p>
          : missing.length > 0 && <p>Enter {missing.join(", ")} for an estimate. Use 0 for a free rate.</p>}
        <p role="status">
          Planned run · {turns} {turns === 1 ? "turn" : "turns"} ·{" "}
          {chars} context characters · {dollars(current.low)} to {dollars(current.high)}
        </p>
        {current.high !== null && <p>
          Upper estimate · {dollars(inputHigh)} input including resent replies · {dollars(outputHigh)} output
        </p>}
        {saved && current.high !== null && comparison.high !== null && (
          <p>Upper estimate vs kept plan · {current.high === comparison.high
            ? "unchanged"
            : dollars(Math.abs(current.high - comparison.high)) + (current.high > comparison.high ? " more" : " less")}</p>
        )}
        <p>
          Assumes the same context each turn at 3–5 characters per token.
          Output ranges from zero to the plan, with prior replies resent.
          Tool definitions, tool results, extra turns, discounts and other
          fees are unknown. This estimate does not limit spending.
        </p>
        <button type="button" disabled={current.high === null} onClick={() => setSaved(plan)}>
          {saved ? "Replace comparison plan" : "Keep plan for comparison"}
        </button>
        {saved && <>
          <p>Kept plan at current rates · {saved.chars} characters · {saved.turns} turns ·{" "}
            {saved.output} output tokens per turn · {dollars(comparison.low)} to {dollars(comparison.high)}</p>
          <button type="button" onClick={() => setSaved(null)}>Use current plan</button>
        </>}
        {usage.totalTokens > 0 && (
          <p>
            Last meter at these rates · {usage.reported ? "Provider reported" :
              usage.reportedSubtotal === undefined ? "Estimated" : "Partly estimated"} ·{" "}
            {formatUsage(usage)} · {dollars(comparison.actual)}.{" "}
            {comparison.position === "unknown" ? "Comparison unavailable." :
              "Meter is " + comparison.position + " the " + (saved ? "kept" : "current") + " range."}
            {" "}Compare only if the meter is for the same run and model.
          </p>
        )}
      </details>
    </>
  );
}
