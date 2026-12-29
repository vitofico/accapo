/** Private correction driver; feature prompts, fallback and attempt policies stay injected. */
import type { Diagnostic } from "@galley/shared";
import type { LanguageModelClient, ModelMessage } from "./model.js";
import type { AgentCompiler } from "./run-agent.js";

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
