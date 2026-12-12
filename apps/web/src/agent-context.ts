import type { ModelMessage, ProjectToolsSeam } from "@galley/agent";
import { buildProjectToolsSeam } from "./agent-project-tools.js";
import type { SessionMessage } from "./components/agent-sessions.js";

/** Explicit scope is enforced before materializing any excluded file. */
export function scopedAgentTools(
  seam: ProjectToolsSeam | undefined,
  paths: readonly string[],
  activePath?: string,
  selection?: string,
): ProjectToolsSeam | undefined {
  if (!seam) return undefined;
  const allowed = new Set(paths.map((path) => path.replace(/^\//, "")));
  return buildProjectToolsSeam(() =>
    seam
      .listFiles()
      .filter((file) => allowed.has(file.path.replace(/^\//, "")))
      .map((file) => ({
        ...file,
        text:
          selection !== undefined && file.path === activePath
            ? selection
            : (seam.readFile(file.path) ?? ""),
      })),
  );
}

/** New sessions start with no context; opt-in sends at most six prior messages. */
export function conversationContext(
  messages: readonly SessionMessage[],
): ModelMessage[] {
  let remaining = 12000;
  const kept: ModelMessage[] = [];
  for (const message of messages.slice(-6).reverse()) {
    if (!remaining) break;
    let content = message.text.slice(-remaining);
    const truncated = content.length < message.text.length;
    if (/^[\uDC00-\uDFFF]/.test(content)) content = content.slice(1);
    if (content) kept.unshift({role:message.role,content});
    remaining -= content.length;
    if (truncated) break;
  }
  return kept;
}

/** A selection remains valid on a refined scratch only while the surrounding text is identical. */
export function refineRange(original: string, draft: string, range: { from: number; to: number }) {
  const { from, to } = range;
  const end = draft.length - (original.length - to);
  if (from < 0 || from >= to || to > original.length || end <= from ||
      draft.slice(0, from) !== original.slice(0, from) || draft.slice(end) !== original.slice(to)) return null;
  return { from, to: end, text: draft.slice(from, end) };
}
