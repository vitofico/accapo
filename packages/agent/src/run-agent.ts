/**
 * `runAgent` — the iterate-until-clean loop (docs/agent-loop.md "State machine").
 *
 * It seeds a SCRATCH string from the base snapshot and drives the model through
 * its tools (read_document / propose_edit / compile, plus the optional read-only
 * project tools), feeding compiler diagnostics back until the scratch compiles
 * cleanly or a cap is hit. It NEVER touches live document state and NEVER
 * auto-applies — on completion the caller holds the final scratch + accumulated
 * edit blocks to present for Accept/Reject.
 *
 * Determinism: the model and compiler are injected, so the whole loop is
 * unit-testable with a fake model + fake compiler — no provider, no WASM
 * (manifest "Determinism" layer; the core-loop acceptance test).
 *
 * Roadmap #3: tool SPECS and BEHAVIOR live in the shared registry
 * (tool-registry.ts). The loop derives the advertised tool set from it and
 * dispatches each call through the matching entry's `run` (a `yield*`, so
 * mid-tool events keep their exact order and timing) — the loop itself only
 * owns turn/abort/outcome bookkeeping. Without `projectTools` the offered set
 * is the IDENTICAL legacy array and every behavior is byte-for-byte unchanged.
 */

import { DEFAULT_MAX_ITERS } from "@galley/shared";
import type {
  AgentEvent,
  AgentRunOutcome,
  CheckResult,
  EditBlock,
} from "@galley/shared";
import type { LanguageModelClient, ModelMessage, ModelStep } from "./model.js";
import { createProjectDraft, type ProjectDraftOptions, type AgentProjectOp } from "./project-draft.js";
import { normalizeNewlines } from "./apply-edits.js";
import { SYSTEM_PROMPT } from "./tools.js";
import {
  DEFAULT_CHUNK_MAX_CHARS,
  DEFAULT_SELECT_MAX_CHARS,
  RETRIEVAL_SYSTEM_PROMPT,
  renderRetrievalRead,
  retrievalActive,
  type RetrievalContextOptions,
} from "./context-view.js";
import {
  hasConstraints,
  type AgentInstructions,
} from "./instructions.js";
import {
  availableToolsLine,
  offeredEntry,
  offeredToolSpecs,
  type ProjectToolsSeam,
  type ToolLoopState,
  type ToolSeams,
} from "./tool-registry.js";

/**
 * What the loop needs from the compiler: a diagnostics-only `check`. A
 * structural subset of `@galley/compiler`'s `Compiler`, injected so the agent
 * package stays decoupled from typst.ts and tests use a fake compiler.
 */
export interface AgentCompiler {
  check(source: string): Promise<CheckResult>;
}

/** Ends an answer that the model could not finish. The interface translates it. */
export const ANSWER_CUT_NOTE = "The answer stopped at the model's output limit.";

export interface RunAgentOptions {
  userRequest: string;
  /** The document source at the start of the run (the scratch base). */
  baseSource: string;
  baseRevision: number;
  model: LanguageModelClient;
  compiler: AgentCompiler;
  /** Cap on self-correction iterations. Defaults to `DEFAULT_MAX_ITERS` (5). */
  maxIters?: number;
  signal?: AbortSignal;
  /** Stable run id; injectable so tests are deterministic. */
  runId?: string;
  /**
   * Context economics (roadmap #9, default OFF). `{ mode: "full" }` (or omitted) is
   * the unchanged whole-document path. `{ mode: "retrieval" }` makes `read_document`
   * return a SELECTED excerpt — but only for a base source larger than
   * `thresholdChars` (decided once per run, so the tool schema + system prompt are
   * stable mid-run). Small docs are byte-for-byte unchanged.
   */
  context?: RetrievalContextOptions;
  /**
   * `.galley/instructions` steering + deterministic constraints (roadmap 14-D,
   * default OFF). `steering` is appended to the system preamble, clearly
   * delimited; `constraints` become a NON-COMPILE success signal: after a clean
   * compile the scratch must also pass `checkConstraints`, otherwise the
   * violations feed back to the model like compile diagnostics and the loop
   * continues (bounded by the same `maxIters`). Without this option the run is
   * byte-for-byte the original behavior.
   */
  instructions?: AgentInstructions;
  /**
   * Read-only project tools (roadmap #3, default OFF). When present, the run
   * additionally offers `search_project` / `list_files` / `read_file`, all
   * answered through these seams against the project AS IT EXISTS AT CALL TIME
   * (multi-file awareness). Absent — every pre-existing call site — the tools
   * are NOT offered and the model-visible request payload is unchanged (the
   * offered set is the identical legacy array object).
   */
  projectTools?: ProjectToolsSeam;
  /** Identity of the scratch file in multi-file diagnostics and project reads. */
  activeFilePath?: string;
  /** Continue after a clean candidate until the model supplies its bounded final answer. */
  requireCompletion?: boolean;
  /** Explicitly approved bounded prior conversation. */
  history?: ModelMessage[];
  selection?: { from: number; to: number };
  projectEditing?: ProjectDraftOptions;
  /** Optional hard next-turn cap; reported usage is preferred over text estimates. */
  maxTotalTokens?: number;
}

/** The generator's return value: everything the caller needs for the diff/Accept. */
export interface AgentRunResult {
  outcome: AgentRunOutcome;
  /** Final scratch source (base -> this is the reviewable diff). */
  finalSource: string;
  /** Edit blocks that were successfully applied, in order — re-matched on Accept. */
  blocks: EditBlock[];
  /** Ordered, individually validated proposal batches for conflict-aware replay. */
  editBatches?: EditBlock[][];
  projectOps?: AgentProjectOp[];
  /** The last compile result, if any compile happened. */
  check: CheckResult | null;
}

export async function* runAgent(
  opts: RunAgentOptions,
): AsyncGenerator<AgentEvent, AgentRunResult, void> {
  const max = opts.maxIters ?? DEFAULT_MAX_ITERS;
  const runId = opts.runId ?? `run-${opts.baseRevision}`;
  const { model, signal } = opts;
  const projectDraft = opts.projectEditing ? createProjectDraft(opts.projectEditing) : undefined;
  const compiler = projectDraft ?? opts.compiler;

  // The loop's mutable per-run state, shared with the registry's tool runs
  // (roadmap #3): the runs mutate scratch/blocks/lastCheck/… exactly where the
  // old inline dispatch mutated the loop's locals, and the loop reads it back
  // for outcome classification. `failedConsecutive` bounds a propose-edit
  // *failure* loop: `compileIters` only advances on a SUCCESSFUL apply (it
  // gates the self-correction cap), so a model that keeps proposing edits whose
  // search text never matches would never hit that cap — only the coarse
  // `maxTurns` ceiling far above. Consecutive failed proposals (bad arguments
  // or no apply) bail out once they reach `max`, resetting the moment an edit
  // lands so a normal "miss, then fix" stays cheap.
  const state: ToolLoopState = {
    scratch: normalizeNewlines(opts.baseSource),
    blocks: [],
    editBatches: [],
    lastCheck: null,
    lastViolations: [],
    compileIters: 0,
    failedConsecutive: 0,
  };

  // 14-D deterministic constraints: when active, "clean" means the compile is
  // ok AND the scratch passes `checkConstraints` — violations feed back to the
  // model exactly like compile diagnostics (a non-compile success signal in
  // iterate-until-clean). Inactive (the default, or an inert constraints
  // object): `lastViolations` stays [] forever, so `cleanNow()` degenerates to
  // the original `lastCheck?.ok` and every branch below is byte-for-byte the
  // original behavior.
  const maybeConstraints = opts.instructions?.constraints;
  const constraints = hasConstraints(maybeConstraints) ? maybeConstraints : null;
  const cleanNow = (): boolean =>
    state.lastCheck?.ok === true && state.lastViolations.length === 0;

  // Decide retrieval activation ONCE per run (so the tool schema + system prompt
  // stay stable mid-run). Inactive → the system/tools/read_document path is
  // byte-for-byte the original full-document behaviour.
  const retrieval = retrievalActive(opts.context, opts.baseSource);
  const baseSystem = retrieval ? RETRIEVAL_SYSTEM_PROMPT : SYSTEM_PROMPT;
  // 14-D steering: append the project's `.galley/instructions` prose to the
  // system preamble, clearly delimited. Absent/empty steering leaves the
  // preamble byte-for-byte unchanged.
  const steering = opts.instructions?.steering?.trim();
  const baseWithCompletion = opts.requireCompletion
    ? `${baseSystem}\nA clean compile validates a candidate, not completion of the request. Complete every requested part, then give a concise final summary of fulfilled and unresolved parts with no tool call.`
    : baseSystem;
  const system = steering
    ? `${baseWithCompletion}\n\nProject instructions (from this project's .galley/instructions file — follow them in every edit and answer):\n${steering}`
    : baseWithCompletion;
  const selection = opts.selection ? { ...opts.selection } : undefined;
  const projectTools = projectDraft?.tools ?? opts.projectTools?.snapshot?.(
    opts.activeFilePath ? { path: opts.activeFilePath, readText: () => selection ? state.scratch.slice(selection.from, selection.to) : state.scratch } : undefined,
  ) ?? opts.projectTools;
  // The advertised tool set, derived from the registry. No projectTools (every
  // pre-existing call site) ⇒ the IDENTICAL legacy array object — the request
  // payload is provably unchanged, not merely equal.
  const tools = offeredToolSpecs({ retrieval, projectTools, projectEditing: !!projectDraft });
  const retrievalMaxChars = opts.context?.maxChars ?? DEFAULT_SELECT_MAX_CHARS;
  const retrievalChunkMaxChars = opts.context?.chunkMaxChars ?? DEFAULT_CHUNK_MAX_CHARS;

  // The seams a registry tool run may touch. `retrieval.render` closes over the
  // LIVE state (scratch + lastCheck at call time), mirroring the old inline
  // read_document branch; the registry stays free of context-view imports.
  const hasProjectTools = projectTools !== undefined;
  const seams: ToolSeams = {
    state,
    compiler,
    max,
    constraints,
    ...(selection ? { selection } : {}),
    ...(projectDraft ? { projectEdit: projectDraft } : {}),
    retrieval: retrieval
      ? {
          active: true,
          render: (args) =>
            renderRetrievalRead(
              args,
              {
                scratch: state.scratch,
                userRequest: opts.userRequest,
                lastCheck: state.lastCheck,
                ...(opts.activeFilePath ? { activeFilePath: opts.activeFilePath } : {}),
                ...(projectTools ? { readFile: (path: string) => projectTools.readFile(path) } : {}),
                maxChars: retrievalMaxChars,
                chunkMaxChars: retrievalChunkMaxChars,
              },
              opts.context?.ranker,
            ),
        }
      : { active: false },
    ...(projectTools ? { projectTools } : {}),
  };

  const result = (outcome: AgentRunOutcome): AgentRunResult => ({
    outcome,
    finalSource: state.scratch,
    blocks: state.blocks,
    editBatches: state.editBatches ?? [],
    ...(projectDraft ? { projectOps: projectDraft.ops() } : {}),
    check: state.lastCheck,
  });

  yield { type: "run_started", runId, baseRevision: opts.baseRevision };

  if (signal?.aborted) {
    yield { type: "run_finished", runId, outcome: "cancelled" };
    return result("cancelled");
  }

  const messages: ModelMessage[] = [...(opts.history ?? []).slice(-6), { role: "user", content: opts.userRequest }];
  let chargedTokens = 0;
  // A prior clean compile cannot establish completion of a later refused edit.
  // An ordinary search miss is recoverable via a successful follow-up edit.
  let refusedEdit = false;

  // Bound total model turns so a misbehaving model can't loop forever even if it
  // never triggers the compile-iteration cap (e.g. only ever reads).
  const maxTurns = max * 3 + 4;

  for (let turn = 0; turn < maxTurns; turn++) {
    if (signal?.aborted) {
      yield { type: "run_finished", runId, outcome: "cancelled" };
      return result("cancelled");
    }

    const inputEstimate = Math.ceil((system.length + JSON.stringify(messages).length) / 4);
    // Before the first call guard its prompt. After it, account each completed
    // request exactly once, including providers with intermittent usage.
    const projectedTokens = turn === 0 ? inputEstimate : chargedTokens;
    if (opts.maxTotalTokens && opts.maxTotalTokens > 0 && projectedTokens >= opts.maxTotalTokens) {
      yield { type: "error", message: "Run token budget reached before the next model turn. Review the current draft or raise the limit for a new run." };
      yield { type: "run_finished", runId, outcome: "error" };
      return result("error");
    }
    let step: ModelStep;
    // Did the streaming path already emit the assistant text as chunks? If so,
    // we must NOT re-emit the whole `step.text` below (that would double-count).
    let textAlreadyStreamed = false;
    try {
      const turnInput = { system, messages, tools, ...(signal ? { signal } : {}) };
      if (model.stepStream) {
        // Streaming turn: drive the generator, emitting each incremental text
        // delta as its own `assistant_text` chunk (reusing the event — the UI
        // accumulates consecutive chunks into one growing block). The generator
        // RETURNS the final ModelStep (full text + tool calls). Tool execution
        // and outcome classification below are SHARED with the non-streaming path.
        const stream = model.stepStream(turnInput);
        let streamed = "";
        let delta = await stream.next();
        while (!delta.done) {
          const chunk = delta.value.text;
          if (chunk) {
            streamed += chunk;
            yield { type: "assistant_text", text: chunk };
          }
          delta = await stream.next();
        }
        step = delta.value;
        // Streamed any text? Then the whole-step emit below is suppressed. If the
        // client streamed nothing but the final step still carries text, fall
        // through and let the shared emit below surface it once.
        textAlreadyStreamed = streamed.length > 0;
      } else {
        step = await model.step(turnInput);
      }
    } catch (err) {
      // Abort wins: if the run was cancelled, the model call almost always
      // throws *because* of the abort (AbortError). Reporting "cancelled"
      // reflects user intent, not the incidental error the abort caused.
      if (signal?.aborted) {
        yield { type: "run_finished", runId, outcome: "cancelled" };
        return result("cancelled");
      }
      const message = err instanceof Error ? err.message : String(err);
      yield { type: "error", message };
      yield { type: "run_finished", runId, outcome: "error" };
      return result("error");
    }

    // Abort wins, even when the step resolved NORMALLY. A non-streaming
    // `model.step()` throws on abort (handled above), but a streaming
    // `stepStream()` can observe the abort, break, and RETURN a final step — so
    // re-check here, BEFORE pushing the assistant message or running any tool, so
    // a Stop never leaks post-abort side effects (edit_applied/compile) or a
    // wrong terminal outcome. Same `cancelled` idiom as the top of the loop.
    if (signal?.aborted) {
      yield { type: "run_finished", runId, outcome: "cancelled" };
      return result("cancelled");
    }

    if (step.usage && step.usage.totalTokens > 0) {
      chargedTokens += step.usage.totalTokens;
      yield { type: "usage", ...step.usage };
    } else {
      const outputTokens = Math.ceil((step.text.length + JSON.stringify(step.toolCalls).length) / 4);
      const totalTokens = inputEstimate + outputTokens;
      chargedTokens += totalTokens;
      yield { type: "usage", estimated: true, inputTokens: inputEstimate, outputTokens, totalTokens };
    }
    if (step.text && !textAlreadyStreamed) yield { type: "assistant_text", text: step.text };
    messages.push({
      role: "assistant",
      content: step.text,
      ...(step.toolCalls.length ? { toolCalls: step.toolCalls } : {}),
    });

    // The last call of a cut reply is incomplete, whatever its arguments look like.
    const cutCall = step.truncated ? step.toolCalls.at(-1) : undefined;

    if (step.toolCalls.length === 0) {
      if (step.truncated) {
        if (step.text) yield { type: "assistant_text", text: "\n\n" };
        yield { type: "assistant_text", text: ANSWER_CUT_NOTE };
      }
      // Terminal classification (the AgentRunOutcome enum is the fixed contract,
      // docs/agent-loop.md): no edits => a question/answer; clean => converged;
      // otherwise the model stopped with unresolved errors. The last bucket is
      // labelled `max_iters_reached` — the enum's catch-all for "stopped, still
      // with errors" — and gets the same UI treatment (present + warn) whether
      // the model gave up early or the cap was hit.
      const completed = !opts.requireCompletion ||
        (step.text.trim().length > 0 && state.failedConsecutive === 0 && !refusedEdit);
      const outcome: AgentRunOutcome =
        state.blocks.length === 0 && !projectDraft?.ops().length ? "no_edits"
          : completed && cleanNow() ? "compiled_clean" : "max_iters_reached";
      yield { type: "run_finished", runId, outcome };
      return result(outcome);
    }

    let converged = false;
    for (const call of step.toolCalls) {
      // Re-check the abort BETWEEN tool calls in a batch (L1-C3): a Stop pressed
      // mid-batch must not keep running the remaining calls (wasted compiles +
      // post-abort events). Same `cancelled` idiom as the top of the loop and the
      // post-stepStream check, so a Stop always yields one clean terminal outcome.
      if (signal?.aborted) {
        yield { type: "run_finished", runId, outcome: "cancelled" };
        return result("cancelled");
      }
      if ((call.name === "propose_edit" || call.name === "propose_files") && state.compileIters >= max) {
        refusedEdit = true;
        messages.push({ role: "tool", content: "Edit budget reached. Summarize fulfilled and unresolved parts without more edits.", toolCallId: call.id, toolName: call.name });
        continue;
      }
      yield { type: "tool_call", tool: call.name, args: call.args };
      let resultText: string;
      let summary: string;

      // Registry dispatch (roadmap #3): resolve the call against the OFFERED
      // entries — a project tool without the seam is exactly as unknown as a
      // hallucinated name, so an un-offered tool can never run. `yield*`
      // forwards the run's events with their original order and timing.
      const entry = offeredEntry(call.name, hasProjectTools, !!projectDraft);
      if (call === cutCall) {
        if (call.name === "propose_edit" || call.name === "propose_files") state.failedConsecutive++;
        resultText = "Your reply hit the output limit. Send fewer or smaller edits.";
        summary = "reply cut at the output limit";
      } else if (entry) {
        let ran;
        try {
          ran = yield* entry.run(seams, call.args);
        } catch (err) {
          // Abort wins: a Stop pressed mid-tool-run almost always surfaces as a
          // rejection (the seam's compile/check observes the abort and throws), so
          // report user intent rather than the incidental error. Same idiom as the
          // model-call catch above.
          if (signal?.aborted) {
            yield { type: "run_finished", runId, outcome: "cancelled" };
            return result("cancelled");
          }
          // A tool/seam rejection must not escape runAgent as an unhandled
          // rejection — that breaks the terminal-event contract (every run ends in
          // exactly one run_finished). Surface it as an error terminal instead.
          const message = err instanceof Error ? err.message : String(err);
          yield { type: "error", message };
          yield { type: "run_finished", runId, outcome: "error" };
          return result("error");
        }
        resultText = ran.resultText;
        summary = ran.summary;
        if (ran.converged === true) converged = true;
      } else {
        // A hallucinated / unsupported tool name. Surface it to the model as a
        // tool-result error (so it can correct on the next turn) instead of
        // silently routing it into propose_edit/parseEdits, and don't crash the loop.
        if (call.name === "propose_files") refusedEdit = true;
        resultText = `Unknown tool "${call.name}". Available tools: ${availableToolsLine(hasProjectTools, !!projectDraft)}.`;
        summary = `unknown tool: ${call.name}`;
      }

      yield { type: "tool_result", tool: call.name, summary };
      messages.push({
        role: "tool",
        content: resultText,
        toolCallId: call.id,
        toolName: call.name,
      });
    }

    // A Stop landing during the LAST tool call of a batch (e.g. while its compile
    // was in flight) must win over the batch's result — otherwise an abort during
    // a converging compile would still report compiled_clean (L1-C3, completeness
    // beyond the between-calls check above).
    if (signal?.aborted) {
      yield { type: "run_finished", runId, outcome: "cancelled" };
      return result("cancelled");
    }
    if (converged && cleanNow() && !opts.requireCompletion) {
      yield { type: "run_finished", runId, outcome: "compiled_clean" };
      return result("compiled_clean");
    }
    if (state.compileIters >= max && !cleanNow()) {
      yield { type: "run_finished", runId, outcome: "max_iters_reached" };
      return result("max_iters_reached");
    }
    // A run that only ever fails to apply edits never advances `compileIters`,
    // so the cap above can't catch it. Bail once consecutive failures reach the
    // same `max` budget — "stopped, still with errors" → max_iters_reached.
    if (state.failedConsecutive >= max) {
      yield { type: "run_finished", runId, outcome: "max_iters_reached" };
      return result("max_iters_reached");
    }
  }

  // Exhausted the total turn budget (a model that never finalizes). Same
  // catch-all classification as a voluntary stop with unresolved errors.
  const outcome: AgentRunOutcome = !opts.requireCompletion && cleanNow()
    ? "compiled_clean"
    : (state.blocks.length > 0 || !!projectDraft?.ops().length)
      ? "max_iters_reached"
      : "no_edits";
  yield { type: "run_finished", runId, outcome };
  return result(outcome);
}
