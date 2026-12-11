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
  return messages
    .slice(-6)
    .reverse()
    .map((message) => {
      const content = message.text.slice(-remaining);
      remaining -= content.length;
      return { role: message.role, content };
    })
    .reverse()
    .filter((message) => message.content.length > 0);
}
