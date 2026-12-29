import { useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import type {
  AgentInstructions,
  LanguageModelClient,
  ProjectToolsSeam,
  RetrievalContextOptions,
} from "@galley/agent";
import type { ProviderConfig } from "@galley/shared";
import { ModelStudy } from "./ModelStudy.js";
import { changedProtectedText, literalOptions, auditTitle } from "../agent-review-policy.js";
import { useAgent, type BuildCheckInput } from "../useAgent.js";
import { buildRefineRun } from "../refine-run.js";
import { ProposalReview, type ConflictResolution } from "./ProposalReview.js";
import {
  planProposalReview,
  sameProposalProject,
  type ProposalProject,
  type ProposalReviewPlan,
  type ProposalRun,
} from "../proposal-review.js";
import { adviceOnlyModel } from "./explain-error.js";
import { coalesce, currentStep, outcomeLabel } from "./agent-trace.js";
import { DiffBody } from "./DiffBody.js";
import { plural, ui } from "../ui-locale.js";
import {
  addToast,
  assistantText,
  DEMO_SEED_REQUEST,
  endedRunText,
  initialRequest,
  parseTokenCap,
  readAgentPreference,
  saveAgentPreference,
  withoutTracedText,
  type Toast,
  type TracedMessage,
} from "./agent-panel-state.js";
import { useAgentSessions } from "./useAgentSessions.js";
import { emptySession, MAX_SESSIONS, sessionToReplace } from "./agent-sessions.js";
import { conversationContext, scopedAgentTools, refineRange } from "../agent-context.js";
import { historyInventory } from "./agent-sessions.js";
import { makeMessage } from "./agent-sessions.js";
import { SessionBar, type AgentModelPicker } from "./SessionBar.js";
import { AgentTranscript } from "./AgentTranscript.js";
import { AgentComposer } from "./AgentComposer.js";
import { composeAgentRequest, resolveFileMentions, type MentionableFile } from "./agent-mentions.js";
import { decideInAppAuto } from "../in-app-auto.js";
import { appendInAppAudit } from "../in-app-audit.js";
import type { AgentAcceptanceMode } from "../agent-acceptance-mode.js";
import "./agent-ux.css";
import "./agent-redesign.css";

/**
 * The IN-APP auto-apply seam (ADR-0025 §4). When provided AND the project is in
 * Auto mode with a mutating role, a finished run is applied through the SAME
 * conflict-aware accept path the manual Accept uses — but only after a pre-apply
 * checkpoint (the Undo target). ANY failure falls back to the Ask `DiffReview`
 * gate. Absent (the single-file shell, or a host with no checkpoint/version API)
 * → the panel is byte-for-byte unchanged: every run shows the Ask gate.
 */
export interface InAppAutoSeam {
  /** The project id (keys the local in-app audit). */
  projectId: string;
  /** Read the project's in-app acceptance mode FRESH at run-finish. */
  mode: () => AgentAcceptanceMode;
  /** Whether the local role may mutate the doc (a viewer never auto-applies). */
  canMutate: boolean;
  /** Take a restorable pre-apply checkpoint; resolves to its version id or null. */
  checkpoint: (request: string) => Promise<string | null>;
  /**
   * The HARDENED final apply (H2). Runs INSIDE ProjectApp, AFTER the checkpoint,
   * and RE-READS LIVE — the project's acceptance mode, `canMutate`, and the active
   * file id + current text — then runs the conflict-aware `resolveAccept` against
   * that FRESH text before `applyAcceptedFileAsAgent`. Returns `true` only if it
   * actually applied; `false` (a flip to Ask, a role drop, or a concurrent edit /
   * conflict) means the caller must FALL BACK to the Ask gate. Never uses the
   * run-finish React closure for any of the gated values.
   */
  commit: (run: {
    runId?: string;
    baseSource: string;
    finalSource: string;
    blocks: { search: string; replace: string }[];
    editBatches?: { search: string; replace: string }[][];
  }) => boolean;
  revision: () => string;
  /** Restore a checkpoint version (the Undo action). */
  restore: (versionId: string) => Promise<boolean>;
  /**
   * Optional: notify the host that the in-app audit changed (a run auto-applied
   * or failed) so it can refresh any merged audit view (the Agent access panel,
   * ADR-0025 §5). Best-effort — never throws across the seam.
   */
  onAudited?: () => void;
}

/** The inline "auto-applied this run" summary + Undo state shown post-apply. */
interface AppliedSummary {
  runId: string;
  request: string;
  outcome: string;
  baseSource: string;
  finalSource: string;
  checkpointVersionId: string;
  appliedRevision: string;
  undone: boolean;
}

interface ReviewWorkspace {
  entry: HTMLElement | null;
  surface: HTMLElement | null;
  projectRevision: number;
  assetRevision: number;
  readProject: () => ProposalProject | null;
  accept: (run: ProposalRun, plan: ProposalReviewPlan) => boolean;
  restoreFocus: () => void;
}

function PendingProposal({
  workspace,
  run,
  request,
  outcome,
  onAccept,
  onReject,
  onRefine,
}: {
  workspace: ReviewWorkspace;
  run: ProposalRun;
  request: string;
  outcome: string;
  onAccept: () => void;
  onReject: () => void;
  onRefine: (instruction: string) => boolean;
}) {
  const [comparison, setComparison] = useState<{ run: ProposalRun; plan: ProposalReviewPlan; generation: number; derived: boolean } | null>(null);
  const [resolution, setResolution] = useState<ConflictResolution | null>(null);
  const entryRef = useRef<HTMLButtonElement>(null);
  const { readProject, projectRevision, assetRevision } = workspace;
  const latest = useMemo(
    () => comparison ? readProject() : null,
    // The project getter reads the CRDT and the resolved binary cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [comparison, readProject, projectRevision, assetRevision],
  );
  const refresh = () => {
    const candidate = comparison?.run ?? run;
    const plan = planProposalReview(readProject(), candidate);
    setComparison((previous) => ({ run: candidate, plan, derived: previous?.derived ?? false, generation: (previous?.generation ?? 0) + 1 }));
  };
  const close = () => {
    setComparison(null);
    window.requestAnimationFrame(() => entryRef.current?.focus());
  };

  return (
    <>
      {workspace.entry && createPortal(
        <div className="workspace-proposal-entry" hidden={comparison !== null}>
          <span>Agent proposal ready</span>
          <button
            ref={entryRef}
            type="button"
            data-testid="proposal-review-open"
            aria-expanded={comparison !== null}
            onClick={refresh}
          >
            Review changes
          </button>
        </div>,
        workspace.entry,
      )}
      {comparison && workspace.surface && createPortal(
        <ProposalReview
          key={comparison.generation}
          currentInput={comparison.plan.project?.input ?? null}
          proposedInput={comparison.plan.proposedInput}
          base={comparison.plan.base}
          next={comparison.plan.next}
          filePath={comparison.plan.project?.path ?? ""}
          request={request}
          outcome={outcome}
          stale={!sameProposalProject(comparison.plan.project, latest)}
          conflict={comparison.plan.conflict}
          requireCleanPreview={comparison.derived}
          originalBase={run.baseSource}
          resolution={resolution}
          onResolution={setResolution}
          onRefresh={refresh}
          onCandidateReview={(candidate) => setComparison(previous => ({ run: candidate, derived: true, plan: planProposalReview(readProject(), candidate), generation: (previous?.generation ?? 0) + 1 }))}
          onAccept={() => {
            if (!workspace.accept(comparison.run, comparison.plan)) return;
            onAccept();
            workspace.restoreFocus();
          }}
          onReject={() => {
            onReject();
            workspace.restoreFocus();
          }}
          onRefine={(instruction) => {
            if (!onRefine(instruction)) return false;
            workspace.restoreFocus();
            return true;
          }}
          onClose={close}
        />,
        workspace.surface,
      )}
    </>
  );
}

/** What an Auto run changed, compared only once the author asks for it. */
function AppliedChanges({ base, next }: { base: string; next: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="agent-applied-changes"
      data-testid="agent-applied-changes"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{ui("Show changes")}</summary>
      {open && <DiffBody base={base} next={next} context={3} />}
    </details>
  );
}

const TOAST_TTL_MS = 5000;
const UNDO_TOAST_TTL_MS = 8000;

/** A blocked store must not keep a finished run out of sight. */
const CHECKPOINT_TIMEOUT_MS = 15_000;

/** The restore point's version id, null when it failed, undefined when it hangs. */
async function restorePointInTime(checkpoint: Promise<string | null>): Promise<string | null | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), CHECKPOINT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([checkpoint, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extract the run's id (ADR-0025 §4) from its event stream. The runId is carried
 * on `run_started`/`run_finished`; we prefer `run_finished` (the terminal event)
 * and fall back to `run_started`. Returns null if neither is present (e.g. a
 * legacy/stubbed run) — the caller then omits runId (it is a hint, never required).
 */
function runIdFromEvents(
  events: { type: string; runId?: string }[],
): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e && e.type === "run_finished" && typeof e.runId === "string")
      return e.runId;
  }
  for (const e of events) {
    if (e && e.type === "run_started" && typeof e.runId === "string")
      return e.runId;
  }
  return null;
}

interface HeldDraft {
  run: ProposalRun | null;
  ops: import("@galley/agent").AgentProjectOp[];
  request: string;
  outcome: string;
  runId: string;
  selection: { from: number; to: number } | null;
  protectedChanges: string[];
  locks: string[] | null;
  /** Why Auto left this draft for manual review, when it did. */
  autoFallback?: string;
}

export function AgentPanel({
  model,
  scope, onScope, switchGuard,
  contextPaths, onContextPaths: setContextPaths,
  projectEditing, onProjectEditing: setProjectEditing,
  savedDrafts,
  provider,
  source,
  reviewWorkspace,
  buildCheckInput,
  activeFilePath,
  compileMode,
  readSelection,
  publishProjectProposal,
  showCostMeter = false,
  tokenBudget,
  context,
  pendingRun,onConsumed,
  instructions,
  projectTools,
  onEditInstructions,
  instructionsActive = false,
  threadId,
  mentionFiles,
  modelPicker,
  autoAccept,
}: {
  model: LanguageModelClient;
  switchGuard?: {current:boolean};
  scope?: "active" | "files" | "selection";
  onScope?: (scope:"active" | "files" | "selection")=>void;
  /** The files chosen as context, kept by the host while other files are opened. */
  contextPaths: readonly string[];
  onContextPaths: Dispatch<SetStateAction<string[]>>;
  projectEditing: boolean;
  onProjectEditing: (allowed: boolean) => void;
  /**
   * Unsent text per chat, kept by the host while other files are opened. In
   * memory only: a private chat's draft must never reach storage.
   */
  savedDrafts: MutableRefObject<Record<string, string>>;
  provider?: ProviderConfig | null;
  source: string;
  reviewWorkspace: ReviewWorkspace;
  /**
   * Optional: transform the scratch into a whole-project compile input for the
   * agent's self-correction (multi-file projects). Omit for single-file.
   */
  buildCheckInput?: BuildCheckInput;
  activeFilePath?: string;
  compileMode?: import("./compiler-mode.js").CompileMode;
  publishProjectProposal?: (request: string, ops: import("@galley/agent").AgentProjectOp[], runId: string) => Promise<boolean>;
  readSelection?: () => { from: number; to: number; text: string } | null;
  /**
   * Optional: show the ESTIMATED token/cost meter. Defaults OFF so the panel's
   * output is byte-for-byte unchanged (the agent e2e suite asserts on it).
   */
  showCostMeter?: boolean;
  /** Optional soft token budget; when the estimate exceeds it, a warning shows. */
  tokenBudget?: number;
  /**
   * Optional retrieval/context options (roadmap #9/#14). When provided, the
   * agent's `read_document` becomes retrieval-aware ONLY past a size threshold
   * (small docs are unchanged); omitted = the whole-doc path, byte-for-byte.
   */
  context?: RetrievalContextOptions;
  /**
   * Optional externally-triggered run (roadmap #11.4b quick-fix): when `nonce`
   * changes, the panel starts a run with `request` and records it in the chat,
   * leaving whatever is typed in the composer alone — still producing a
   * reviewable diff (Accept stays mandatory; never auto-applied). The
   * default-OFF case (prop absent) leaves the panel byte-for-byte unchanged.
   *
   * `adviceOnly` (roadmap #18.4 explain-error) marks the run as ADVICE: the
   * model is wrapped so `propose_edit` is stripped (the document can never
   * change) and the completed run shows NO diff/Accept gate — the streamed
   * text IS the result. Absent/false keeps the quick-fix path byte-for-byte.
   */
  pendingRun?: { request: string; nonce: number; adviceOnly?: boolean; selection?: {from:number; to:number; text:string}; valid?:()=>boolean };
  onConsumed?:()=>void;
  /**
   * Optional `.galley/instructions` steering + deterministic constraints
   * (roadmap 14-D). Threaded to `agent.run` at every call site so the loop
   * honors the project's instructions. Absent (the default, and always for the
   * single-file shell) → the agent run is byte-for-byte unchanged.
   */
  instructions?: AgentInstructions;
  /**
   * Optional read-only project tools seam (roadmap #3): lets the agent
   * search/list/read the whole live project (search_project / list_files /
   * read_file), default OFF. Threaded to `agent.run` at every call site.
   * Absent (the default, and always for the single-file shell) → the offered
   * tool set and the request payload are byte-for-byte unchanged.
   */
  projectTools?: ProjectToolsSeam;
  /**
   * Optional 14-D authoring hook: open the project-instructions editor. When
   * provided, a small header button surfaces it (and whether instructions are
   * currently active). Absent → no button, byte-for-byte unchanged.
   */
  onEditInstructions?: () => void;
  /** Whether the project has live `.galley/instructions` (a subtle "active" hint). */
  instructionsActive?: boolean;
  /**
   * Optional #15 @-mention seam: a lazy getter for the project's live files
   * (canonical path + text). When provided, typing `@<path>` in the composer
   * offers a suggestion list and attaches the referenced files' contents to the
   * run as extra context. Absent (the single-file shell) → no suggestions and the
   * request is byte-for-byte unchanged.
   */
  mentionFiles?: () => MentionableFile[];
  /**
   * Optional project/room id that keys the persisted multi-session conversation
   * history (#15). Two projects with different ids keep isolated histories.
   * Absent (e.g. the single-file shell, which has no room id to thread) → a
   * single default key. DISPLAY + LOCAL-STATE ONLY — the sessions never touch the
   * document.
   */
  threadId?: string;
  /**
   * Optional #15 model picker: the current model id, a lazy lister (the provider's
   * available models), and a setter. When
   * provided, a compact "Model: …" control lets the author switch the model the
   * run uses. Absent (Demo model / single-file shell) → no control, byte-for-byte
   * unchanged.
   */
  modelPicker?: AgentModelPicker;
  /**
   * Optional in-app Auto seam (ADR-0025 §4). When present and the project is in
   * Auto mode (with a mutating role), a finished run auto-applies through the
   * manual-Accept-equivalent path (checkpoint → conflict re-check via `onAccept`
   * → local audit → applied summary + Undo); any failure falls back to the Ask
   * `DiffReview` gate. Absent → every run shows the Ask gate, byte-for-byte.
   */
  autoAccept?: InAppAutoSeam;
}) {
  const sx = useAgentSessions(threadId, () => new Set([...chatsInUse(), ...chatsWithText()]));
  // A project without conversations starts with an example.
  const [drafts, showDrafts] = useState(() => (savedDrafts.current = {
    [sx.activeId]: initialRequest(sx.sessions),
    ...savedDrafts.current,
  }));
  const setDrafts = (change: (old: Record<string, string>) => Record<string, string>) =>
    showDrafts(savedDrafts.current = change(savedDrafts.current));
  // The panel this one replaces gives back the prompt of a run it stopped after
  // this one first read the drafts.
  useEffect(() => showDrafts(savedDrafts.current), [savedDrafts]);
  const request = drafts[sx.activeId] ?? "";
  const setRequest = (text: string) => setDrafts((old) => ({ ...old, [sx.activeId]: text }));
  /** The composer text the current run was sent with; null for other run starts. */
  const sentDraft = useRef<string | null>(null);
  /** The chat whose last Send was refused because of its pending draft. */
  const blockedSend = useRef<string | null>(null);
  const carriedDraft = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const agent = useAgent();
  const runProjectRevision = useRef<number | null>(null);
  const [projectPublishPending, setProjectPublishPending] = useState(false);
  const [held, setHeld] = useState<Record<string, HeldDraft>>({});
  const draft = held[sx.activeId];
  const [undoing, setUndoing] = useState(false);
  const passage = useRef<{ from: number; to: number } | null>(null);
  const privateRun = useRef(false);
  const [protect, setProtect] = useState(false);
  const [values, setValues] = useState<string[]>([]);
  const protectRun = useRef<string[] | null>(null);
  const [contextOpenForLocks, setContextOpenForLocks] = useState(false);
  const choices = useMemo(() => protect && contextOpenForLocks ? literalOptions(source) : [], [protect, contextOpenForLocks, source]);
  const startProtection = (inherited?: string[] | null) => {
    // Refinement may expand protection but must not silently narrow it.
    const next = protect ? values : null;
    protectRun.current = inherited == null ? next : next == null ? inherited
      : !inherited.length || !next.length ? [] : [...new Set([...inherited, ...next])];
    setValues([]);
    setProtect(false);
  };
  // Kept per project on this device: the panel remounts for every opened file,
  // and a spending cap must not lapse silently.
  const [includeHistory, setIncludeHistory] = useState(
    () => readAgentPreference("agentIncludeHistory", threadId) === "1",
  );
  const [tokenCap, setTokenCap] = useState(
    () => String(parseTokenCap(readAgentPreference("agentTokenCap", threadId)) || ""),
  );
  const [localScope, setLocalScope] = useState<"active" | "files" | "selection">("active");
  const contextScope = scope ?? localScope;
  const setContextScope = onScope ?? setLocalScope;
  const [contextOpen,setContextOpen] = useState(false);
  const previewTools = useMemo(() => contextOpen ? projectTools?.snapshot?.() ?? projectTools : undefined,
    [contextOpen, projectTools, reviewWorkspace.projectRevision]);
  const availableContextFiles = previewTools?.listFiles() ?? [];
  const allowedPaths = contextScope === "files" ? [...new Set([...(activeFilePath ? [activeFilePath] : []), ...contextPaths])] : activeFilePath ? [activeFilePath] : [];
  /** Attach a file the author picked, without bringing back an earlier choice. */
  const addToContext = (path: string) => {
    if (contextScope === "selection" || allowedPaths.includes(path)) return;
    setContextPaths(contextScope === "files" ? [...contextPaths, path] : [path]);
    setContextScope("files");
  };
  const addedPaths = contextScope === "files" ? contextPaths.filter((path) => path !== activeFilePath) : [];
  const history = includeHistory ? conversationContext(sx.active.messages) : [];
  const inventory = historyInventory({ sessions: sx.sessions });
  const scopedTools = (selection?: string) => scopedAgentTools(projectTools, allowedPaths, activeFilePath, selection);
  const driverOptions = () => ({ activeFilePath, compileMode, history, maxTotalTokens: parseTokenCap(tokenCap) || undefined, projectEditing: projectEditing && contextScope !== "selection" });
  const lastNonce = useRef<number | null>(null);
  // 11.8c — refine the pending proposal: the ORIGINAL base of the current refine
  // CHAIN (the doc the FIRST proposal started from). Null when no chain is active
  // (a plain, un-refined proposal). When set, Accept resolves the LATEST proposal
  // against THIS base (a single whole-source block original→final) so a chained
  // Accept LANDS while the live doc is still the original — yet stays conflict-
  // aware (if the user typed during the chain, resolveAccept re-matches and never
  // clobbers). Without it a chained proposal's blocks reference the prior, still
  // un-landed proposal's content and would always conflict.
  const chainBaseRef = useRef<string | null>(null);
  // True while the CURRENT/last run is advice-only (#18.4): suppresses the
  // DiffReview gate. Reset by any normal run (Send or a quick-fix pendingRun).
  const [adviceRun, setAdviceRun] = useState(false);
  const manualSelectionReview = useRef(false);

  // THE CONCURRENT-LATER SEAM: the session a run is bookkept against. Set to the
  // active session at EVERY run start (Send, pendingRun, refine). Run-end effects
  // append the assistant message to THIS session — not whichever is active when
  // the run completes — so a user switching sessions mid-run can't misroute the
  // result. `live` + the DiffReview are gated on this still equalling the active
  // session, so an off-screen run's stream/diff never bleed into another session.
  const runningSessionId = useRef<string | null>(null);

  // The user request that started the CURRENT run — captured at every run start
  // (Send, pendingRun, refine) and read at run-finish for the in-app audit/Undo
  // summary. A ref (not state) so it never triggers a re-render.
  const runRequestRef = useRef<string>("");
  // The last run's transcript entry, while the live trace still shows its text.
  const tracedMessage = useRef<TracedMessage | null>(null);
  /** Bookkeeping shared by every run start: its audit title, chat and chat entry. */
  const recordRunStart = (text: string, entry = text) => {
    runRequestRef.current = text;
    runningSessionId.current = sx.activeId;
    sentDraft.current = null;
    setToasts((ts) => ts.filter((t) => t.kind !== "error"));
    sx.appendMessage(sx.activeId, makeMessage({ role: "user", text: entry, at: Date.now() }));
  };
  /** Record a stopped or failed run and give its unanswered prompt back. */
  const recordRunEnd = (status: "stopped" | "error", outcome: string, line: string) => {
    const target = runningSessionId.current;
    if (!target) return;
    const text = endedRunText(agent.events, line);
    const message = makeMessage({ role: "assistant", text, status, outcome, at: Date.now() });
    tracedMessage.current = text === line ? null : { id: message.id, rest: line };
    sx.appendMessage(target, message);
    const sent = sentDraft.current;
    if (sent !== null) setDrafts((old) => (old[target] ? old : { ...old, [target]: sent }));
  };
  // This panel belongs to one file: leaving the file aborts the run, so its chat
  // must say so. Saving a message is synchronous and works during unmount.
  const leaveRun = useRef(() => {});
  leaveRun.current = () => {
    if (agent.running) recordRunEnd("stopped", "cancelled", ui("Stopped when you left this file."));
  };
  useEffect(() => () => leaveRun.current(), []);

  // The in-app Auto applied-summary + Undo, set once a finished run auto-applies
  // (ADR-0025 §4). When set (and still the active session), it REPLACES the Ask
  // DiffReview gate with an "applied + Undo" affordance. Cleared by a fresh run.
  const [appliedSummary, setAppliedSummary] = useState<AppliedSummary | null>(
    null,
  );
  // True while a finished run's hardened auto-apply is in flight (the async
  // checkpoint → apply). Suppresses the Ask DiffReview gate so it never flashes
  // before the apply lands; cleared on success (the summary takes over) OR on a
  // fallback (the gate is then revealed).
  const [autoApplyPending, setAutoApplyPending] = useState(false);
  // Guards the run-finish auto-apply effect against double-firing for one result
  // (the effect is keyed on `agent.result`, but React may re-run it; the apply is
  // a one-shot per result). Holds the result object already auto-handled.
  const autoHandledResult = useRef<typeof agent.result>(null);
  // Checkpointing outlives the model run. Invalidate that independent promise
  // on unmount or a fresh request so an abandoned result can never commit.
  const autoApplyGeneration = useRef(0);
  useEffect(
    () => () => {
      autoApplyGeneration.current += 1;
    },
    [],
  );

  // Build the conflict-aware accept run for the CURRENT held result — identical
  // to the manual DiffReview Accept path so auto-apply and Accept resolve the
  // SAME blocks the SAME way. A REFINED proposal (a chain is active) resolves the
  // LATEST final source against the chain's ORIGINAL base as one whole-source
  // block; a plain proposal uses the run's own base + blocks. Returns null when
  // there is no held result/base to apply.
  const buildAcceptRun = (): ProposalRun | null => {
    if (!agent.result || agent.baseSource === null || agent.result.projectOps?.length) return null;
    const chainBase = chainBaseRef.current;
    const finalSource = agent.result.finalSource;
    const runId = runIdFromEvents(agent.events);
    const identity = runId ? { runId } : {};
    return chainBase !== null
      ? {
          ...identity,
          baseSource: chainBase,
          finalSource,
          blocks: [{ search: chainBase, replace: finalSource }],
        }
      : {
          ...identity,
          baseSource: agent.baseSource,
          finalSource,
          blocks: agent.result.blocks,
          ...(agent.result.editBatches ? { editBatches: agent.result.editBatches } : {}),
        };
  };

  // ADR-0025 §4 — the hardened in-app auto-apply sequence. Already gated by
  // `decideInAppAuto` (mode Auto + canMutate). Here we enforce the RUNTIME
  // preconditions that decision could not know, FALLING BACK to the Ask gate on
  // any failure (we do NOT set the applied summary, so the held result's
  // DiffReview renders as normal, with the reason beside it):
  //   1. checkpoint (the Undo target) — null or too slow ⇒ fall back to Ask;
  //   2. apply via `seam.commit` (H2) — runs INSIDE ProjectApp and RE-READS LIVE
  //      mode / canMutate / the active file text, then the SAME conflict-aware
  //      resolveAccept the manual Accept uses; false ⇒ audit `failed`, fall back to Ask;
  //   3. on success ⇒ audit `applied` (+checkpointVersionId) and show the inline
  //      applied summary + Undo INSTEAD of the Accept/Reject gate.
  const runInAppAuto = async (
    seam: InAppAutoSeam,
    run: {
      runId?: string;
      baseSource: string;
      finalSource: string;
      blocks: { search: string; replace: string }[];
    editBatches?: { search: string; replace: string }[][];
    },
    runId: string | null,
    request: string,
    outcome: string,
  ): Promise<void> => {
    const generation = autoApplyGeneration.current;
    const id = runId ?? `run-${Date.now().toString(36)}`;
    const before = seam.revision();
    const target = runningSessionId.current;
    const fallBack = (reason: string) => {
      if (target) explainFallback(target, reason);
      setAutoApplyPending(false); // reveal the Ask gate
    };
    const checkpointVersionId = await restorePointInTime(seam.checkpoint(request));
    if (generation !== autoApplyGeneration.current) return;
    if (checkpointVersionId === null) return fallBack("the restore point could not be saved");
    if (checkpointVersionId === undefined) return fallBack("saving the restore point took too long");
    if (seam.revision() !== before) return fallBack("the project changed while the restore point was being saved");

    // H2: apply through the hardened seam (NOT the stale `onAccept` closure). The
    // seam re-reads mode / canMutate / the live file text AFTER the checkpoint, so
    // a role drop, a flip to Ask, or a concurrent edit during the checkpoint window
    // is caught here and falls back to the Ask gate.
    let applied = false;
    try {
      applied = seam.commit(run);
    } catch {
      applied = false;
    }
    if (!applied) {
      // Conflict / apply refusal: record the failure and fall back to the Ask gate.
      appendInAppAudit(seam.projectId, {
        runId: id,
        request,
        fileCount: 1,
        at: Date.now(),
        state: "failed",
        checkpointVersionId,
      });
      seam.onAudited?.();
      fallBack("it overlaps a newer edit, or Auto or editing was turned off");
      return;
    }
    const appliedRevision = seam.revision();
    // Applied. Audit it (with the Undo target), clear the agent's held result so
    // the DiffReview unmounts, and show the inline applied summary + Undo.
    appendInAppAudit(seam.projectId, {
      runId: id,
      request,
      fileCount: 1,
      at: Date.now(),
      state: "applied",
      checkpointVersionId,
    });
    seam.onAudited?.();
    if (runningSessionId.current) dropDraft(runningSessionId.current);
    chainBaseRef.current = null;
    agent.clear();
    setAutoApplyPending(false);
    setAppliedSummary({
      runId: id,
      request,
      outcome,
      baseSource: run.baseSource,
      finalSource: run.finalSource,
      checkpointVersionId,
      appliedRevision,
      undone: false,
    });
    pushToast("finished", "Applied automatically");
  };

  // The ONE normal-Send run path (diff + mandatory Accept). It records the user
  // prompt in the active session, pins the run's target session, then starts a
  // fresh NORMAL run via the existing `agent.run` — never advice-only, never
  // auto-applied. Guards mirror Send: an empty request or an in-flight run is a
  // no-op. @-mention contents are attached to the SENT request only; the recorded
  // message stays the user's raw prompt.
  const onSend = () => {
    if (agent.running || !request.trim() || projectPublishPending || undoing) return;
    if (draft) {
      blockedSend.current = sx.activeId;
      pushToast("error", "Review, refine or reject this draft before sending again, or start a new chat.");
      return;
    }
    const selection = contextScope === "selection" ? readSelection?.() : null;
    if (contextScope === "selection" && (!selection || source.slice(selection.from, selection.to) !== selection.text)) { pushToast("error", "Select a current passage in the editor before sending."); return; }
    passage.current = selection ? { from: selection.from, to: selection.to } : null;
    privateRun.current = !!sx.active.ephemeral;
    startProtection();
    manualSelectionReview.current = false;
    setAdviceRun(false);
    autoApplyGeneration.current += 1;
    setAutoApplyPending(false);
    setAppliedSummary(null); // a fresh run clears any prior auto-applied summary
    chainBaseRef.current = null; // a fresh run starts a new chain (11.8c)
    runProjectRevision.current = reviewWorkspace.projectRevision;
    recordRunStart(request);
    sentDraft.current = request;
    blockedSend.current = null;
    setRequest("");
    const files = mentionFiles?.() ?? [];
    const skipped = resolveFileMentions(request, files).filter(file => !allowedPaths.includes(file.path));
    if (skipped.length)
      pushToast("error", ui("Not attached, because outside the document context: {files}").replace("{files}", () => skipped.map(file => file.path).join(", ")));
    const sent = composeAgentRequest(request, files.filter(file => allowedPaths.includes(file.path)).map(file => selection && file.path === activeFilePath ? { ...file, text: selection.text } : file));
    void agent.run(
      sent,
      source,
      model,
      buildCheckInput,
      context,
      instructions,
      scopedTools(selection?.text),
      { ...driverOptions(), ...(selection ? { selection: { from: selection.from, to: selection.to } } : {}) },
    );
  };

  // Quick-fix (#11.4b) / explain (#18.4): an action on a diagnostic pushes a
  // scoped request here and starts the run. Edge-detected on `nonce` so it fires
  // once per click, not on every re-render. A quick-fix run yields a normal diff
  // the human still Accepts; an explain run is advice-only — its model is
  // wrapped so propose_edit never reaches the loop (no edits, no diff).
  useEffect(() => {
    if (!pendingRun) return;
    if (lastNonce.current === pendingRun.nonce) return;
    lastNonce.current = pendingRun.nonce;
    onConsumed?.();
    if(pendingRun.valid&&!pendingRun.valid()){
      pushToast("error",pendingRun.selection ? "The passage changed. Select it again." : "This diagnostic changed. Refresh the preview before retrying.");return;
    }
    // Diagnostic prompts can themselves quote text outside the selection.
    // Never queue that content for a later Send under a narrower scope.
    const selection = pendingRun.selection;
    if (selection && (contextScope !== "selection" || !selection.text || source.slice(selection.from, selection.to) !== selection.text)) {
      pushToast("error", "The passage changed. Select it again.");
      return;
    }
    if (!selection && contextScope === "selection") {
      pushToast("error", "This shortcut needs file context. Send a request about the selection, or choose file context and try again.");
      return;
    }
    if (draft || agent.running || projectPublishPending || undoing) {
      pushToast("error", "Finish the current task or open a new chat before starting another request.");
      return;
    }
    passage.current = selection ? {from:selection.from, to:selection.to} : null;
    privateRun.current = !!sx.active.ephemeral;
    startProtection();
    runProjectRevision.current = reviewWorkspace.projectRevision;
    const advice = pendingRun.adviceOnly === true;
    manualSelectionReview.current = !!selection;
    setAdviceRun(advice);
    autoApplyGeneration.current += 1;
    setAutoApplyPending(false);
    setAppliedSummary(null); // a fresh run clears any prior auto-applied summary
    chainBaseRef.current = null; // a fresh run starts a new chain (11.8c)
    recordRunStart(pendingRun.request);
    void agent.run(
      pendingRun.request,
      source,
      advice ? adviceOnlyModel(model) : model,
      buildCheckInput,
      context,
      instructions,
      scopedTools(selection?.text),
      selection ? { ...driverOptions(), history: [], projectEditing: false,
        selection: { from: selection.from, to: selection.to } } : driverOptions(),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRun?.nonce]);

  // Toasts for run finished / stopped / error. Driven by edge-detected state
  // transitions (a new result, a new stopped flag, or a new error string). An
  // error stays until it is dismissed or a run starts: it is often the only place
  // that says why a request was refused.
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const lastResult = useRef(agent.result);
  const lastStopped = useRef(agent.stopped);
  const lastError = useRef(agent.error);
  // Track outstanding auto-dismiss timers so they can be cleared on unmount (no
  // setState-after-unmount; no leaked timers).
  const toastTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (sx.removedForSpace > 0)
      pushToast("error", ui("This browser had no room for more chats. The oldest ones were removed."));
  }, [sx.removedForSpace]);

  const dismissToast = (id: number) => setToasts((ts) => ts.filter((t) => t.id !== id));
  const pushToast = (kind: Toast["kind"], message: string, deleted?: Toast["deleted"]) => {
    const id = ++toastSeq.current;
    setToasts((ts) => addToast(ts, { id, kind, message, ...(deleted ? { deleted } : {}) }));
    if (kind === "error") return;
    const timer = setTimeout(() => {
      toastTimers.current.delete(timer);
      dismissToast(id);
    }, deleted ? UNDO_TOAST_TTL_MS : TOAST_TTL_MS);
    toastTimers.current.add(timer);
  };

  useEffect(() => {
    if (agent.result && agent.result !== lastResult.current) {
      pushToast("finished", ui("Run finished: {outcome}").replace("{outcome}", outcomeLabel(agent.result.outcome)));
      // #15: record the completed run as an assistant message in the run's TARGET
      // session (display-only). The streamed assistant text IS the body; the run's
      // outcome + tool-step count annotate it.
      const text = assistantText(agent.events);
      const stepCount = coalesce(agent.events).filter((r) => r.kind === "event").length;
      // ADR-0025 §4: the agent run's id (a grouping/correlation hint, never an
      // authenticator) carried from the run events onto this assistant message and
      // the in-app audit entry, so a later Undo can be correlated to the run.
      const runId = runIdFromEvents(agent.events);
      const target = runningSessionId.current;
      if (target) {
        const message = makeMessage({
          role: "assistant",
          text,
          status: "finished",
          outcome: agent.result.outcome,
          stepCount,
          at: Date.now(),
          ...(runId !== null ? { runId } : {}),
        });
        tracedMessage.current = message.text ? { id: message.id, rest: "" } : null;
        sx.appendMessage(target, message);
      }
      const run = buildAcceptRun();
      const ops = agent.result.projectOps ?? [];
      const changed = run && run.finalSource !== run.baseSource;
      const locks = protectRun.current;
      const protectedChanges = !locks ? [] : ops.length
        ? ops.flatMap(op => changedProtectedText(op.baseText, op.proposedText, locks).map(key => op.path + " · " + key))
        : run ? changedProtectedText(run.baseSource, run.finalSource, locks) : [];
      if (target && !adviceRun && (changed || ops.length)) {
        const record = {
          run, ops, outcome: agent.result.outcome, runId: runId ?? "local",
          request: auditTitle(runRequestRef.current, privateRun.current, sx.sessions.find(session => session.id === target)?.ephemeral), selection: passage.current, protectedChanges, locks,
        };
        setHeld(previous => ({ ...previous, [target]: record }));
      }
      // ADR-0025 §4 — IN-APP AUTO. On run finish, when the project is in Auto mode
      // and the role can mutate, apply through the manual-Accept-EQUIVALENT path:
      // checkpoint (Undo target) → conflict re-check via `onAccept` → local audit →
      // applied summary + Undo. ANY failure FALLS BACK to the Ask DiffReview gate.
      // Advice-only runs change nothing, so they never auto-apply. Guarded against
      // double-fire per result.
      if (
        autoAccept && !manualSelectionReview.current && run && changed && !protectedChanges.length &&
        !adviceRun &&
        agent.result !== autoHandledResult.current &&
        decideInAppAuto({
          mode: autoAccept.mode(),
          canMutate: autoAccept.canMutate,
        }).autoApply
      ) {
        autoHandledResult.current = agent.result;
        const request = auditTitle(runRequestRef.current,privateRun.current,sx.sessions.find(session => session.id === target)?.ephemeral);
        const outcome = agent.result.outcome;
        if (outcome === "compiled_clean") {
          setAutoApplyPending(true); // suppress the Ask gate while the apply is in flight
          void runInAppAuto(autoAccept, run, runId, request, outcome);
        } else if (target) explainFallback(target, "the draft did not compile cleanly");
      }
    }
    lastResult.current = agent.result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.result]);

  useEffect(() => {
    if (agent.stopped && !lastStopped.current) {
      pushToast("stopped", "Run stopped.");
      recordRunEnd("stopped", "cancelled", "Stopped by you");
    }
    lastStopped.current = agent.stopped;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.stopped]);

  useEffect(() => {
    if (agent.error && agent.error !== lastError.current) {
      pushToast("error", `Error: ${agent.error}`);
      recordRunEnd("error", "error", agent.error);
    }
    lastError.current = agent.error;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.error]);

  // `live` is shown only when the run being driven targets the session the user
  // is currently viewing. Phase 1 runs one agent at a time, so switching away
  // mid-run simply hides its live trace until you switch back; the finished
  // assistant message is still routed to the originating session either way.
  const live =
    runningSessionId.current === sx.activeId
      ? { running: agent.running, events: agent.events }
      : null;

  useEffect(()=>{
    if (switchGuard) switchGuard.current=!!sx.active.ephemeral || agent.running || autoApplyPending || projectPublishPending || Object.keys(held).length>0;
    return ()=>{if(switchGuard) switchGuard.current=false;};
  },[switchGuard,sx.active.ephemeral,agent.running,autoApplyPending,projectPublishPending,held]);
  const activeChat = useRef(sx.activeId);
  useEffect(()=>{
    if(activeChat.current!==sx.activeId) {
      const previous = activeChat.current;
      const carried = carriedDraft.current;
      carriedDraft.current = null;
      if (carried !== null) setDrafts(old => ({ ...old, [previous]: "", [sx.activeId]: carried }));
      setValues([]);
      setProtect(false);
      activeChat.current=sx.activeId;
    }
  },[sx.activeId]);
  /** Chats that must stay: each holds a draft, or a run that still has to end. */
  function chatsInUse(): Set<string> {
    const busy = agent.running || autoApplyPending || undoing ? runningSessionId.current : null;
    return new Set([...Object.keys(held), ...(busy ? [busy] : [])]);
  }
  function chatsWithText(): string[] {
    return Object.keys(drafts).filter((id) => drafts[id]?.trim());
  }
  function newChat() {
    const carried = draft && blockedSend.current === sx.activeId && request.trim() ? request : null;
    const inUse = chatsInUse();
    // The active chat may hold text: the author is sent back to it, not past it.
    const empty = emptySession(sx, new Set([...inUse, ...chatsWithText().filter((id) => id !== sx.activeId)]));
    if (empty?.id === sx.activeId) {
      composerRef.current?.focus();
      return;
    }
    if (empty) sx.select(empty.id);
    else {
      const replaced = sessionToReplace(sx.sessions, inUse);
      if (!replaced && sx.sessions.length >= MAX_SESSIONS) {
        pushToast("error", "Review the oldest chat or delete another chat first.");
        return;
      }
      if (replaced && (replaced.messages.length > 0 || drafts[replaced.id]?.trim()) &&
        !window.confirm(ui("The chat list is full. This removes the oldest chat “{title}”.").replace("{title}", () => replaced.title))) return;
      sx.create(inUse);
    }
    carriedDraft.current = carried;
  }
  function deleteChat(id: string): boolean {
    if (id === runningSessionId.current && (agent.running || autoApplyPending || undoing)) {
      pushToast("error", "Stop the run first.");
      return false;
    }
    if (held[id] && !window.confirm("Discard the pending draft and delete this chat?")) return false;
    const session = sx.sessions.find((candidate) => candidate.id === id);
    dropDraft(id);
    sx.remove(id);
    if (session && (session.messages.length > 0 || drafts[id]?.trim()))
      pushToast("notice", ui("Deleted “{title}”.").replace("{title}", () => session.title),
        { session, wasActive: id === sx.activeId });
    return true;
  }
  function undoDelete(toast: Toast) {
    const { session, wasActive } = toast.deleted!;
    if (sx.sessions.length >= MAX_SESSIONS) {
      pushToast("error", ui("The chat list is full. Delete another chat first."));
      return;
    }
    sx.restore(session, wasActive);
    dismissToast(toast.id);
  }
  /** Clearing text must also reach the chats that Undo could still bring back. */
  function forgetDeletedChats() {
    setToasts((ts) => ts.filter((t) => !t.deleted));
  }
  function neutralize(chat?:string) {
    if(!chat || chat===runningSessionId.current) privateRun.current=true;
    setHeld(old=>Object.fromEntries(Object.entries(old).map(([id,value])=>
      [id,chat && chat!==id ? value : {...value,request:"Private AI edit"}])));
  }
  function dropDraft(session: string) {
    setHeld(previous => {
      const remaining = { ...previous };
      delete remaining[session];
      return remaining;
    });
  }
  function explainFallback(session: string, reason: string) {
    setHeld(previous => {
      const record = previous[session];
      return record ? { ...previous, [session]: { ...record, autoFallback: ui("Auto did not apply this change: {reason}. Review it before accepting.").replace("{reason}", ui(reason)) } } : previous;
    });
  }
  function finishReview() {
    dropDraft(sx.activeId);
    if (runningSessionId.current === sx.activeId && !agent.running) {
      chainBaseRef.current = null;
      agent.clear();
    }
  }
  const pendingProposal = draft?.run && !(autoApplyPending && runningSessionId.current === sx.activeId) ? (
    <PendingProposal
      key={draft.runId}
      workspace={reviewWorkspace}
      run={draft.run}
      request={draft.request}
      outcome={draft.outcome}
      onAccept={finishReview}
      onReject={finishReview}
      onRefine={(instruction) => {
        if (!draft.run || agent.running || autoApplyPending || projectPublishPending) {
          pushToast("error", "Wait for the other run to finish.");
          return false;
        }
        const args = buildRefineRun(draft.run.finalSource, instruction);
        if (!args) return false;
        const proposedRange = draft.selection ?? (contextScope === "selection" ? readSelection?.() : null);
        const range = proposedRange && refineRange(draft.run.baseSource, args.baseSource, proposedRange);
        if ((draft.selection || contextScope === "selection") && (!range || (!draft.selection && source !== draft.run.baseSource))) {
          pushToast("error", "The selected passage could not be located in the draft. Review it before starting a new request.");
          return false;
        }
        chainBaseRef.current = draft.run.baseSource;
        passage.current = proposedRange ? { from: proposedRange.from, to: proposedRange.to } : null;
        privateRun.current = !!sx.active.ephemeral;
        manualSelectionReview.current = !!draft.selection;
        startProtection(draft.locks);
        setAdviceRun(false);
        autoApplyGeneration.current += 1;
        setAutoApplyPending(false);
        setAppliedSummary(null);
        recordRunStart(instruction, `Refine: ${instruction}`);
        runProjectRevision.current = reviewWorkspace.projectRevision;
        // Keep the previous proposal available until a replacement is ready.
        void agent.run(
          args.request, args.baseSource, model, buildCheckInput, context, instructions,
          range ? scopedAgentTools(projectTools, activeFilePath ? [activeFilePath] : [], activeFilePath, range.text) : scopedTools(),
          { ...driverOptions(), projectEditing: false, ...(range ? { selection: { from: range.from, to: range.to } } : {}) },
        );
        return true;
      }}
    />
  ) : null;

  // ADR-0025 §4 — the inline applied summary + Undo. Replaces the Accept/Reject
  // gate once a finished run auto-applied: a one-line "applied automatically"
  // notice and an Undo that restores the pre-apply checkpoint (the same restore
  // the version history uses). Only shown for the run's active session; once
  // undone it reads as such (the doc is back at the checkpoint).
  const appliedNode =
    appliedSummary && runningSessionId.current === sx.activeId ? (
      <div
        className="diff-review agent-auto-applied"
        data-testid="agent-auto-applied"
      >
        <div className="diff-head">
          <span>
            {appliedSummary.undone
              ? "Reverted the auto-applied change"
              : `Applied automatically (${outcomeLabel(appliedSummary.outcome)})`}
          </span>
          {autoAccept && !appliedSummary.undone && (
            <span className="diff-actions">
              <button
                type="button"
                data-testid="agent-auto-undo"
                title="Restore the document to before this run was applied"
                disabled={undoing}
                onClick={async () => {
                  if (appliedSummary.appliedRevision !== autoAccept.revision()) {
                    pushToast("error", "Newer edits are present. Compare the checkpoint in History before restoring.");
                    return;
                  }
                  setUndoing(true);
                  try {
                    const ok = await autoAccept.restore(appliedSummary.checkpointVersionId);
                    if (ok) setAppliedSummary(s => s === appliedSummary ? { ...s, undone: true } : s);
                    else pushToast("error", "Undo could not finish. Check the recovery notice and retry.");
                  } catch { pushToast("error", "Undo failed. You can try again."); }
                  finally { setUndoing(false); }
                }}
              >
                {undoing ? "Restoring…" : "Undo"}
              </button>
            </span>
          )}
        </div>
        {!appliedSummary.undone && (
          <AppliedChanges
            key={appliedSummary.runId}
            base={appliedSummary.baseSource}
            next={appliedSummary.finalSource}
          />
        )}
      </div>
    ) : null;

  const runIsHere = runningSessionId.current === sx.activeId;
  const savingRestorePoint = autoApplyPending && runIsHere;
  const reviewReady = !!draft && !savingRestorePoint && !(agent.running && runIsHere);
  const runningElsewhere = agent.running && !runIsHere
    ? sx.sessions.find((session) => session.id === runningSessionId.current)
    : undefined;
  const latestError = toasts.filter((t) => t.kind === "error").at(-1);
  const latestNotice = toasts.filter((t) => t.kind !== "error").at(-1);

  return (
    <section className="agent" data-testid="agent-panel">
      {/* Always mounted: screen readers announce changes to a live region, not a
          region that arrives together with its first message. */}
      <div className="sr-only" role="status" aria-atomic="false" data-testid="agent-status">
        {latestNotice && <p key={latestNotice.id}>{latestNotice.message}</p>}
        {agent.running && runIsHere && <p>{currentStep(agent.events)}</p>}
        {savingRestorePoint && <p>{ui("Saving a restore point…")}</p>}
        {reviewReady && <p>{ui("Agent proposal ready.")} {draft.autoFallback}</p>}
      </div>
      <div className="sr-only" role="alert" data-testid="agent-alert">
        {latestError && <p key={latestError.id}>{latestError.message}</p>}
      </div>
      {!(agent.running && runIsHere) && pendingProposal}
      {savingRestorePoint && <p data-testid="agent-auto-saving">{ui("Saving a restore point…")}</p>}
      {reviewReady && draft.autoFallback && <p data-testid="agent-auto-fallback">{draft.autoFallback}</p>}
      {draft && draft.protectedChanges.length > 0 && <p role="alert">Manual review required. Protected content changed — {draft.protectedChanges.join(", ")}.</p>}
      {Object.keys(held).length > 0 && <small>Pending drafts stay in memory while this file is open. {sx.sessions.filter(session => held[session.id] && session.id !== sx.activeId).map(session => <button key={session.id} type="button" onClick={() => sx.select(session.id)}>Review in {session.title}</button>)}</small>}
      <SessionBar
        sessions={sx.sessions}
        active={sx.active}
        onSelect={sx.select}
        onNew={newChat}
        onRename={sx.rename}
        onDelete={deleteChat}
        instructionsActive={instructionsActive}
        {...(modelPicker ? { modelPicker } : {})}
        {...(onEditInstructions ? { onEditInstructions } : {})}
      />

      {draft?.ops.length && publishProjectProposal ? <div>
        <p>{plural(draft.ops.length, "Project draft: 1 file change. Nothing has been applied.", "Project draft: {n} file changes. Nothing has been applied.")}</p>
        <button disabled={projectPublishPending} onClick={async () => {
          const ops = draft.ops;
          if (!ops) return;
          setProjectPublishPending(true);
          try { if (await publishProjectProposal(auditTitle(draft.request,false,sx.active.ephemeral), ops, draft.runId)) finishReview(); }
          catch { pushToast("error", "Could not prepare atomic review. The project draft is retained; try again."); }
          finally { setProjectPublishPending(false); }
        }}>Send project changes to atomic review</button>
        <button disabled={projectPublishPending} onClick={finishReview}>Reject project draft</button>
      </div> : null}
      {/* Keyed by chat, so another chat opens at its latest message. */}
      <AgentTranscript
        key={sx.activeId}
        messages={withoutTracedText(sx.active.messages, live && !live.running && live.events.length ? tracedMessage.current : null)}
        live={live}
        diff={appliedNode}
      />

      {!sx.saved && sx.clearState !== "failed" && <p role="alert" data-testid="agent-chats-unsaved">{ui("New messages are not saved: this browser has no room for them or blocks storage. Delete old chats to keep them after a reload.")}</p>}
      {sx.clearState === "failed" && <p role="alert">Cleared in memory only. This device may still hold conversation text. Retry in Context, budget and privacy before closing.</p>}
      {agent.running && runProjectRevision.current !== null && reviewWorkspace.projectRevision !== runProjectRevision.current && <p role="status">The live project changed during this run. The model uses its captured scratch; acceptance will recheck conflicts.</p>}
      <details className="agent-context-controls" onToggle={e=>setContextOpen(e.currentTarget.open)}>
        <summary><span>Context, budget and privacy</span> · {contextScope === "selection" ? "Selected passage only" : contextScope === "files" ? "Chosen files" : "Active file"}</summary>
        {contextOpen && <>
        {publishProjectProposal && <label><input type="checkbox" checked={projectEditing} disabled={contextScope === "selection"} onChange={event => setProjectEditing(event.target.checked)} />Allow project edit/create proposals (manual atomic review)</label>}
        <label>Document context <select aria-label="Document context" value={contextScope} onChange={event => setContextScope(event.target.value as typeof contextScope)}>
          <option value="active">Active file only</option><option value="files">Choose project files</option>
          {readSelection && <option value="selection">Selected passage only</option>}
        </select></label>
        {contextScope === "files" && availableContextFiles.filter(file => file.path !== activeFilePath).map(file => <label key={file.fileId}>
          <input type="checkbox" checked={contextPaths.includes(file.path)} onChange={event => setContextPaths(paths => event.target.checked ? [...paths, file.path] : paths.filter(path => path !== file.path))} />{file.path}
        </label>)}
        <p>Excluded files are unavailable to model reads and searches. Compilation still checks the project and may return dependency diagnostics. Limited context can reduce answer quality.</p>
        <details><summary>Inspect passages available to this run</summary>{allowedPaths.map(path => <div key={path}><strong>{path}</strong><pre>{contextScope === "selection" ? readSelection?.()?.text ?? "No passage selected" : previewTools?.readFile(path) ?? (path===activeFilePath ? source : "Unavailable")}</pre></div>)}</details>
        <label><input type="checkbox" checked={includeHistory} onChange={event => {
          setIncludeHistory(event.target.checked);
          saveAgentPreference("agentIncludeHistory", threadId, event.target.checked ? "1" : "");
        }} />Include recent conversation (up to six messages)</label>
        <label><input type="checkbox" checked={protect} disabled={agent.running} onChange={event => {
          setProtect(event.target.checked);
          setValues([]);
        }} />Require manual review when quantities, equations or citation keys change</label>
        {protect && <details onToggle={event => setContextOpenForLocks(event.currentTarget.open)}>
          <summary>{values.length ? "Protect only selected literals (" + values.length + ")" : "Protect all literals"} · next run and refinements</summary>
          <p>Choose exact values from this file to allow other values to change. Select none to protect all. Ambiguous selections require review. Check computed values yourself.</p>
          <div className="agent-literal-options">
            {[...new Set([...values, ...choices.slice(0, 100)])].map(value =>
              <label key={value}><input type="checkbox" checked={values.includes(value)}
                onChange={event => setValues(old => event.target.checked ? [...old, value] : old.filter(v => v !== value))} />
                <code>{value}</code></label>)}
          </div>
          {choices.length > 100 && <p>Showing the first 100 distinct values. Leave all unchecked to cover the full file.</p>}
        </details>}
        <details><summary>Project instructions sent ({instructions?.steering?.trim().length ?? 0} characters)</summary><pre>{instructions?.steering?.trim() || "No steering text"}</pre><p>Deterministic rules run during checks. Their results can enter the conversation.</p></details>
        <p>The approved history below is resent to the currently selected model destination with each Send. Turn this off or create a new session to start fresh.</p>
        <details><summary>Inspect conversation to resend ({history.length} messages, {history.reduce((n, m) => n + m.content.length, 0)} of 12,000 characters, newest first retained)</summary><pre>{history.map(message => `${message.role}: ${message.content}`).join("\n\n") || "No conversation history will be sent."}</pre></details>
        <label>Hard next-turn token cap (0 disables)<input aria-label="Hard next-turn token cap" type="number" min="0" value={tokenCap}
          onChange={event => {
            setTokenCap(event.target.value);
            saveAgentPreference("agentTokenCap", threadId, String(parseTokenCap(event.target.value) || ""));
          }}
          onBlur={() => setTokenCap(String(parseTokenCap(tokenCap) || ""))} /></label>
        {modelPicker && <ModelStudy model={model} usage={agent.usage} previous={modelPicker.previous}
          restore={()=>{if(modelPicker.previous) modelPicker.onSelect(modelPicker.previous);}}
          chars={request.length + (instructions?.steering?.trim().length ?? 0) + history.reduce((n,m)=>n+m.content.length,0) +
            (contextScope==="selection" ? readSelection?.()?.text.length ?? 0 :
              allowedPaths.reduce((n,path)=>n+(path===activeFilePath?source.length:previewTools?.readFile(path)?.length ?? 0),0))} />}
        <p>Stops before another model turn once combined usage reaches the cap; each turn uses provider totals or a text estimate when unavailable. A current turn may exceed the cap.</p>
        <label><input type="checkbox" checked={sx.active.ephemeral === true} onChange={event => { if(event.target.checked) neutralize(sx.activeId); sx.setPrivate(sx.activeId, event.target.checked); }} />Private conversation: keep this session in memory only</label>
        <label>Clear conversation text older than <select aria-label="Conversation retention" value={sx.retentionDays ?? 0} onChange={event => {
          forgetDeletedChats();
          sx.setRetentionDays(Number(event.target.value), new Set([...chatsInUse(), ...chatsWithText()]));
        }}><option value="0">Keep until cleared</option><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option></select></label>
        <p>This project has {inventory.sessions} conversations, {inventory.messages} messages, {inventory.characters} text characters. Auto retains an audit and a document checkpoint for Undo. Private runs use a neutral audit title. Clearing conversation text does not erase checkpoints or earlier audit titles.</p>
        <button type="button" disabled={agent.running} onClick={() => {neutralize(); setDrafts(() => ({})); forgetDeletedChats(); sx.purgeText(chatsInUse());}}>{sx.clearState === "failed" ? "Retry clearing project conversations" : "Clear project conversation text"}</button>
        {sx.clearState === "cleared" && <p role="status">Saved conversation text cleared on this device.</p>}
        </>}
      </details>

      {addedPaths.length > 0 && <ul className="agent-context-files" aria-label={ui("Files in context")} data-testid="agent-context-files">
        {addedPaths.map((path) => <li key={path}>{path}<button type="button"
          aria-label={ui("Remove {path} from the context").replace("{path}", () => path)}
          onClick={(event) => {
            setContextPaths((paths) => paths.filter((other) => other !== path));
            // This button goes with its file; a keyboard needs a next place.
            if (event.detail === 0) composerRef.current?.focus();
          }}>×</button></li>)}
      </ul>}
      <AgentComposer
        textareaRef={composerRef}
        request={request}
        {...(provider !== undefined ? { provider } : {})}
        onRequestChange={setRequest}
        selectOnFocus={request === DEMO_SEED_REQUEST}
        onSend={onSend}
        onStop={agent.cancel}
        running={agent.running}
        {...(runningElsewhere ? { runningElsewhere: { title: runningElsewhere.title, onOpen: () => sx.select(runningElsewhere.id) } } : {})}
        usage={agent.usage}
        showCost={showCostMeter}
        {...(mentionFiles ? { mentionFiles } : {})}
        contextPaths={allowedPaths}
        onMention={addToContext}
        {...(tokenBudget !== undefined ? { tokenBudget } : {})}
      />

      {toasts.length > 0 && (
        <div
          className="galley-toasts"
          data-testid="agent-toasts"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`galley-toast galley-toast-${t.kind}`}
              data-testid={`agent-toast-${t.kind}`}
            >
              <span>{t.message}</span>
              {t.deleted && (
                <button
                  type="button"
                  data-testid="agent-undo-delete"
                  onClick={(event) => {
                    undoDelete(t);
                    // This button goes with the notice; a keyboard needs a next place.
                    if (event.detail === 0) composerRef.current?.focus();
                  }}
                >
                  {ui("Undo")}
                </button>
              )}
              <button
                type="button"
                className="galley-toast-dismiss"
                aria-label="Dismiss"
                onClick={() => dismissToast(t.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
