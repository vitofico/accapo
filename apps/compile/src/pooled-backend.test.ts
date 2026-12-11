import { expect, it } from "vitest";
import { createPooledIsolatedBackend } from "./pooled-backend.js";
import type { IsolatedReply, IsolatedJob } from "./isolated-backend.js";

it("reuses a healthy thread, recycles bounded jobs and replaces timed-out threads", async () => {
  const workers: Array<{
    terminated: number;
    deliver: (r: IsolatedReply) => void;
    jobs: IsolatedJob[];
  }> = [];
  const pool = createPooledIsolatedBackend({
    size: 1,
    maxJobs: 2,
    timeoutMs: 20,
    createWorker: () => {
      const rec = {
        terminated: 0,
        deliver: (_r: IsolatedReply) => {},
        jobs: [] as IsolatedJob[],
      };
      workers.push(rec);
      return {
        post: (job) => {
          rec.jobs.push(job);
          if (job.input !== "hang")
            queueMicrotask(() =>
              rec.deliver({
                jobId: job.jobId,
                result: {
                  ok: true,
                  diagnostics: [],
                  pageCount: 1,
                  durationMs: 0,
                },
              }),
            );
        },
        onMessage: (cb) => {
          rec.deliver = cb;
        },
        onError: () => {},
        terminate: async () => {
          rec.terminated++;
        },
      };
    },
  });
  await pool.check("first");
  await pool.check("second");
  expect(workers).toHaveLength(1);
  expect(workers[0]!.terminated).toBe(1);
  await expect(pool.check("hang")).rejects.toMatchObject({ reason: "timeout" });
  expect(workers[1]!.terminated).toBe(1);
  await expect(pool.check("fresh")).resolves.toMatchObject({ ok: true });
  expect(workers).toHaveLength(3);
  await pool.dispose();
  expect(workers[2]!.terminated).toBe(1);
});

it("never shares one worker between simultaneous jobs and has bounded admission", async () => {
  let creates = 0;
  const pool = createPooledIsolatedBackend({
    size: 1,
    timeoutMs: 1000,
    createWorker: () => {
      creates++;
      return {
        post: () => {},
        onMessage: () => {},
        onError: () => {},
        terminate: async () => {},
      };
    },
  });
  const controller = new AbortController();
  const first = pool
    .check("first", { signal: controller.signal })
    .catch((e) => e);
  await expect(pool.check("second")).rejects.toThrow(/busy/);
  expect(creates).toBe(1);
  controller.abort();
  expect(await first).toMatchObject({ name: "AbortError" });
  await pool.dispose();
});

it("a real reused engine cannot import a file absent from the next project", async () => {
  const { realWorkerFactory } = await import("./isolated-backend.js");
  const pool = createPooledIsolatedBackend({
    createWorker: realWorkerFactory(),
    size: 1,
  });
  try {
    const first = {
      kind: "project" as const,
      main: "/main.typ",
      files: [
        { path: "/main.typ", text: '#include "/private.typ"' },
        { path: "/private.typ", text: "Project A" },
      ],
    };
    expect((await pool.check(first)).ok).toBe(true);
    expect(
      (await pool.check({ ...first, files: first.files.slice(0, 1) })).ok,
    ).toBe(false);
    expect((await pool.check("Project B")).ok).toBe(true);
  } finally {
    await pool.dispose();
  }
}, 60_000);
