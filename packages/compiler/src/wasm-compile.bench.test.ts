import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import { TypstEngine } from "./typst-engine.js";

// BENCH=1 pnpm exec vitest run --reporter=verbose packages/compiler/src/wasm-compile.bench.test.ts
// Run this file alone in a fresh process for each revision. RSS includes Node,
// Vitest and WASM. It is sampled at block boundaries, not a WASM heap counter.
it.skipIf(process.env.BENCH !== "1")(
  "measures sustained vector compilation over 300 edits to a 200-page project",
  async () => {
    const require = createRequire(import.meta.url);
    const compilerDir = dirname(
      require.resolve("@myriaddreamin/typst-ts-web-compiler"),
    );
    const fonts = new URL("../../../apps/web/public/fonts/", import.meta.url);
    const engine = await TypstEngine.create({
      compilerModule: new Uint8Array(
        readFileSync(join(compilerDir, "typst_ts_web_compiler_bg.wasm")),
      ),
      fontBlobs: readdirSync(fonts)
        .filter((name) => /\.(otf|ttf)$/.test(name))
        .sort()
        .map((name) => new Uint8Array(readFileSync(new URL(name, fonts)))),
    });
    const pages = 200;
    const source = Array.from(
      { length: pages },
      (_, i) => `= Test ${i + 1}\nText with $x^2$.\n`,
    ).join("#pagebreak()\n");
    const initialRssBytes = process.memoryUsage.rss();
    const blocks = [];
    const blockSize = 50;
    for (let offset = 0; offset < 300; offset += blockSize) {
      const ms: number[] = [];
      for (let i = 0; i < blockSize; i++) {
        const input: ProjectInput = {
          kind: "project",
          main: "/main.typ",
          files: [
            { path: "/main.typ", text: source + "\nRevision " + (offset + i) },
          ],
        };
        // Include source mapping into the VFS, layout and vector generation.
        // Exclude the renderer, artifact hashing and preview navigation.
        const start = performance.now();
        const { result } = await engine["compileVector"](input);
        ms.push(performance.now() - start);
        if (!result?.length)
          throw new Error(`No vector at edit ${offset + i + 1}`);
      }
      ms.sort((a, b) => a - b);
      blocks.push({
        throughEdit: offset + blockSize,
        samplesMs: ms,
        p50Ms: ms[Math.ceil(0.5 * blockSize) - 1],
        p95Ms: ms[Math.ceil(0.95 * blockSize) - 1],
        compilesPerSecond: (1000 * blockSize) / ms.reduce((a, b) => a + b, 0),
        rssBytes: process.memoryUsage.rss(),
      });
    }
    console.log(
      "wasm-compile",
      JSON.stringify({
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        pages,
        blockSize,
        initialRssBytes,
        blocks,
      }),
    );
  },
  300_000,
);
