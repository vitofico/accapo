/**
 * Agent panel — pure helpers for the composer, its notices and the transcript
 * entry of a run. No React, so the rules are tested in the node env.
 */
import type { AgentEvent } from "@galley/shared";
import { coalesce } from "./agent-trace.js";
import {
  MAX_TEXT_LEN,
  type AgentSession,
  type SessionMessage,
} from "./agent-sessions.js";

/** One-off example prompt offered while a project has no conversation yet. */
export const DEMO_SEED_REQUEST = "Add a demo section to the document.";

/** The example is only for a first run: one Send must not add it to real work. */
export function initialRequest(
  sessions: readonly Pick<AgentSession, "messages">[],
): string {
  return sessions.some((session) => session.messages.length > 0)
    ? ""
    : DEMO_SEED_REQUEST;
}

/** A notification shown inside the agent section. */
export interface Toast {
  id: number;
  kind: "finished" | "stopped" | "error";
  message: string;
}

const MAX_TOASTS = 3;

/** Repeating the newest toast replaces it, so its new id also restarts its timer. */
export function addToast(toasts: readonly Toast[], toast: Toast): Toast[] {
  const newest = toasts.at(-1);
  const repeated =
    newest?.kind === toast.kind && newest.message === toast.message;
  return [...(repeated ? toasts.slice(0, -1) : toasts), toast].slice(
    -MAX_TOASTS,
  );
}

/** The assistant text streamed so far. */
export function assistantText(events: AgentEvent[]): string {
  return coalesce(events)
    .map((row) => (row.kind === "text" ? row.text : ""))
    .join("");
}

/** Keep the text a stopped or failed run already produced, followed by how it ended. */
export function endedRunText(events: AgentEvent[], status: string): string {
  const room = Math.max(0, MAX_TEXT_LEN - status.length - 2);
  const partial = assistantText(events).trim().slice(0, room);
  return partial ? `${partial}\n\n${status}` : status;
}

/** A recorded run whose text the live trace still shows; `rest` is what the trace lacks. */
export interface TracedMessage {
  id: string;
  rest: string;
}

/** Drop the text the visible trace already shows, so an answer is read once. */
export function withoutTracedText(
  messages: SessionMessage[],
  traced: TracedMessage | null,
): SessionMessage[] {
  if (!traced) return messages;
  return messages.flatMap((message) =>
    message.id !== traced.id
      ? [message]
      : traced.rest
        ? [{ ...message, text: traced.rest }]
        : [],
  );
}

/** The cap in tokens; 0 (also for an empty or invalid field) means no cap. */
export function parseTokenCap(text: string): number {
  return Math.max(0, Number(text) || 0);
}

type AgentPreference = "agentTokenCap" | "agentIncludeHistory";

const preferenceKey = (name: AgentPreference, projectId: string | undefined) =>
  `galley.${name}.${projectId ?? "default"}`;

/** Per-project run settings, kept on this device. Empty when unset or unavailable. */
export function readAgentPreference(
  name: AgentPreference,
  projectId: string | undefined,
): string {
  try {
    return (
      globalThis.localStorage?.getItem(preferenceKey(name, projectId)) ?? ""
    );
  } catch {
    return "";
  }
}

export function saveAgentPreference(
  name: AgentPreference,
  projectId: string | undefined,
  value: string,
): void {
  try {
    if (value)
      globalThis.localStorage?.setItem(preferenceKey(name, projectId), value);
    else globalThis.localStorage?.removeItem(preferenceKey(name, projectId));
  } catch {
    /* optional preference */
  }
}
