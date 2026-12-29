/** Private correction driver; feature prompts, fallback and attempt policies stay injected. */
import type { Diagnostic } from "@galley/shared";
import type { LanguageModelClient, ModelMessage } from "./model.js";
import type { AgentCompiler } from "./run-agent.js";

/** A remark a model puts around the code: one short line that is no Typst markup. */
function isRemark(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length <= 200 && !/\n|^[=#$/<+-]/.test(trimmed);
}

/**
 * Pull Typst source out of an assistant reply. The model is told to emit raw
 * source, but real models often wrap it in a ```` ```typst ```` fence. Only a fence
 * around the whole answer is a wrapper: a document can hold code blocks of its own,
 * so the wrapper ends at the LAST fence of its length, and a reply that begins with
 * more than a short remark is the document itself.
 */
export function unwrapTypst(reply: string): string {
  const text = reply.trim();
  const open =
    /^(`{3,})[ \t]*(?:typ|typst|typc)[ \t]*$/im.exec(text) ??
    /^(`{3,})[ \t]*$/m.exec(text);
  if (!open) return text;
  const tagged = open[0].trim() !== open[1];
  const start = open.index + open[0].length;
  const close = [...text.slice(start).matchAll(/^(`{3,})[ \t]*$/gm)]
    .filter((m) => m[1] === open[1])
    .at(-1);
  if (!close) return text;
  const before = text.slice(0, open.index);
  const after = text.slice(start + close.index + close[0].length);
  // "Here is the figure:" announces the code, so notes of any length can follow it.
  const announced =
    isRemark(before) && (/:\s*$/.test(before) || isRemark(after));
  // Without a language the fence may be the document's own first code block.
  if (tagged ? before && !announced : before || after) return text;
  return text.slice(start, start + close.index).trim();
}

export async function runSnippetCorrection(options: {
  model: LanguageModelClient;
  compiler: AgentCompiler;
  messages: ModelMessage[];
  system: string;
  maxAttempts: number;
  extract(text: string): string;
  fallback: string;
  retry(source: string, diagnostics: Diagnostic[]): string;
  signal?: AbortSignal;
}): Promise<{
  typst: string;
  ok: boolean;
  attempts: number;
  diagnostics: Diagnostic[];
}> {
  let typst = options.fallback;
  let diagnostics: Diagnostic[] = [];
  let attempts = 0;
  for (let round = 0; round < options.maxAttempts; round++) {
    const step = await options.model.step({
      system: options.system,
      messages: options.messages,
      tools: [],
      ...(options.signal ? { signal: options.signal } : {}),
    });
    options.signal?.throwIfAborted();
    options.messages.push({ role: "assistant", content: step.text });
    typst = options.extract(step.text) || options.fallback;
    const check = await options.compiler.check(typst);
    options.signal?.throwIfAborted();
    attempts = round + 1;
    diagnostics = check.diagnostics;
    if (check.ok) return { typst, ok: true, attempts, diagnostics: [] };
    if (round < options.maxAttempts - 1)
      options.messages.push({
        role: "user",
        content: options.retry(typst, diagnostics),
      });
  }
  return { typst, ok: false, attempts, diagnostics };
}
