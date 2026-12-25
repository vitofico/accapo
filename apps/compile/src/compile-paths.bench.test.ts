/** Controlled, opt-in benchmarks. Never a timing assertion in the unit gate. */
import { describe, it } from "vitest";
import { writeFileSync } from "node:fs";
import { createPooledIsolatedBackend } from "./pooled-backend.js";
import { compileWorkerModules, createNodeEngine } from "./engine.js";
import {
  createIsolatedBackend,
  realWorkerFactory,
} from "./isolated-backend.js";
import type { ProjectInput } from "@galley/shared";

export function percentile(values: number[], quantile: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)] ?? 0;
}
function fixture(pages: number, illustrated: boolean): ProjectInput {
  const pixel = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  return {
    kind: "project",
    main: "/main.typ",
    files: [
      {
        path: "/main.typ",
        text: Array.from(
          { length: pages },
          (_, i) =>
            `= Page ${i + 1}\nA document with prose and $x^2 + y^2 = z^2$.\n${illustrated ? '#image("/pixel.png", width: 10pt)\n' : ""}${i < pages - 1 ? "#pagebreak()" : ""}`,
        ).join("\n"),
      },
    ],
    ...(illustrated
      ? { binaryFiles: [{ path: "/pixel.png", bytes: pixel }] }
      : {}),
  };
}

describe.skipIf(process.env.BENCH !== "1")(
  "real compile paths benchmark",
  () => {
    it("reports end-to-end cold and repeated render p50/p95 and process high-water RSS", async () => {
      const samples = Math.max(
        1,
        Math.min(20, Number(process.env.BENCH_SAMPLES) || 5),
      );
      const rows: unknown[] = [];
      for (const [name, pages, illustrated] of [
        ["small", 2, false],
        ["illustrated", 10, true],
        ["book", 200, false],
      ] as const) {
        for (const path of [
          "reused-engine",
          "isolated-worker",
          "precompiled-worker",
          "pooled-worker",
        ] as const) {
          const input = fixture(pages, illustrated);
          const boot = performance.now();
          const backend =
            path === "precompiled-worker"
              ? createIsolatedBackend({
                  createWorker: realWorkerFactory(
                    undefined,
                    undefined,
                    await compileWorkerModules(),
                  ),
                })
              : path === "isolated-worker"
                ? createIsolatedBackend({ createWorker: realWorkerFactory() })
                : path === "pooled-worker"
                  ? createPooledIsolatedBackend({
                      createWorker: realWorkerFactory(),
                      size: 1,
                    })
                  : await createNodeEngine();
          const cold = await backend.render(input);
          if (!cold.ok)
            throw new Error(`${name}: ${JSON.stringify(cold.diagnostics)}`);
          const coldMs = performance.now() - boot;
          let sampledRss = process.memoryUsage().rss;
          const sampler = setInterval(() => {
            sampledRss = Math.max(sampledRss, process.memoryUsage().rss);
          }, 5);
          const warm: number[] = [];
          const incremental: number[] = [];
          try {
            for (let i = 0; i < samples; i++) {
              for (const edited of [false, true]) {
                const next = edited
                  ? {
                      ...input,
                      files: input.files.map((f) => ({
                        ...f,
                        text: f.text + `\nRevision ${i}`,
                      })),
                    }
                  : input;
                const start = performance.now();
                const result = await backend.render(next);
                if (!result.ok) throw new Error(`${name}: render failed`);
                (edited ? incremental : warm).push(performance.now() - start);
                sampledRss = Math.max(sampledRss, process.memoryUsage().rss);
              }
            }
          } finally {
            clearInterval(sampler);
          }
          rows.push({
            name,
            path,
            pages: cold.pageCount,
            samples,
            coldMs,
            warmP50: percentile(warm, 0.5),
            warmP95: percentile(warm, 0.95),
            incrementalP50: percentile(incremental, 0.5),
            incrementalP95: percentile(incremental, 0.95),
            sampledRss,
            processLifetimeHighWaterRss: process.resourceUsage().maxRSS * 1024,
          });
          if ("dispose" in backend && typeof backend.dispose === "function")
            await backend.dispose();
        }
      }
      const report = {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        rows,
        limits:
          "Node paths only; OS high-water is cumulative. Browser edit-to-paint is measured separately.",
      };
      if (process.env.BENCH_OUTPUT)
        writeFileSync(
          process.env.BENCH_OUTPUT,
          JSON.stringify(report, null, 2),
        );
      console.log(JSON.stringify(report, null, 2));
    }, 300_000);
  },
);
