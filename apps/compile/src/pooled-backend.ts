import type { CompileInput, CompileOp } from "@galley/shared";
import type { CompileBackend, CompileJobOptions } from "./index.js";
import {
  CompileUnavailableError,
  type IsolatedWorker,
  type IsolatedReply,
} from "./isolated-backend.js";

/** Explicit experiment: bounded warm threads with the same hard termination.
 * Not the deployment default. Every engine retains manifest-reset isolation. */
export function createPooledIsolatedBackend(options: {
  createWorker: () => IsolatedWorker;
  size?: number;
  timeoutMs?: number;
  maxJobs?: number;
}): CompileBackend & { dispose(): Promise<void> } {
  const size = options.size ?? 2;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxJobs = options.maxJobs ?? 50;
  if (![size, timeoutMs, maxJobs].every((n) => Number.isInteger(n) && n > 0))
    throw new Error("Invalid compile pool limits");
  type Slot = {
    worker: IsolatedWorker;
    busy: boolean;
    jobs: number;
    reply?: (r: IsolatedReply) => void;
    fault?: (e: Error) => void;
  };
  const slots = new Set<Slot>();
  let sequence = 0;
  let disposed = false;
  function slot(): Slot {
    for (const entry of slots) if (!entry.busy) return entry;
    if (disposed || slots.size >= size)
      throw new CompileUnavailableError("compile pool busy", "fault");
    const entry: Slot = {
      worker: options.createWorker(),
      busy: false,
      jobs: 0,
    };
    entry.worker.onMessage((r) => entry.reply?.(r));
    entry.worker.onError((e) => entry.fault?.(e));
    slots.add(entry);
    return entry;
  }
  async function run(
    op: CompileOp,
    input: CompileInput,
    jobOptions?: CompileJobOptions,
  ): Promise<unknown> {
    if (jobOptions?.signal?.aborted)
      throw new DOMException("compile cancelled", "AbortError");
    const entry = slot();
    entry.busy = true;
    const jobId = ++sequence;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, value?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        jobOptions?.signal?.removeEventListener("abort", abort);
        delete entry.reply;
        delete entry.fault;
        entry.jobs++;
        if (error || disposed || entry.jobs >= maxJobs) {
          slots.delete(entry);
          void Promise.resolve(entry.worker.terminate()).catch(() => {});
        } else entry.busy = false;
        if (error) reject(error);
        else resolve(value);
      };
      const abort = () =>
        finish(new DOMException("compile cancelled", "AbortError"));
      const timer = setTimeout(
        () =>
          finish(new CompileUnavailableError("compile timed out", "timeout")),
        timeoutMs,
      );
      entry.reply = (reply) => {
        if (reply.jobId !== jobId) return;
        finish(
          reply.unavailable
            ? new CompileUnavailableError(
                "compile capacity unavailable",
                reply.unavailable,
              )
            : reply.error !== undefined
              ? new Error(reply.error)
              : undefined,
          reply.result,
        );
      };
      entry.fault = (e) =>
        finish(new CompileUnavailableError(e.message, "fault"));
      jobOptions?.signal?.addEventListener("abort", abort, { once: true });
      if (jobOptions?.signal?.aborted) abort();
      else {
        try {
          entry.worker.post({ jobId, op, input });
        } catch {
          finish(
            new CompileUnavailableError("compile worker post failed", "fault"),
          );
        }
      }
    });
  }
  return {
    check: (input, opts) =>
      run("check", input, opts) as ReturnType<CompileBackend["check"]>,
    render: (input, opts) =>
      run("render", input, opts) as ReturnType<CompileBackend["render"]>,
    export: (input, opts) =>
      run("export", input, opts) as ReturnType<CompileBackend["export"]>,
    async dispose() {
      disposed = true;
      for (const entry of slots)
        entry.fault?.(new Error("compile pool disposed"));
      await Promise.all([...slots].map((entry) => entry.worker.terminate()));
      slots.clear();
    },
  };
}
