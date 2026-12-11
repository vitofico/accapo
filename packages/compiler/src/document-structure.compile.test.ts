import { it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { TypstEngine } from "./typst-engine.js";
const require = createRequire(import.meta.url);
const wasm = (pkg: string, file: string) =>
  new Uint8Array(readFileSync(join(dirname(require.resolve(pkg)), file)));
it("queries evaluated generated headings and real table headers from the exact compiled input", async () => {
  const engine = await TypstEngine.create({
    compilerModule: wasm(
      "@myriaddreamin/typst-ts-web-compiler",
      "typst_ts_web_compiler_bg.wasm",
    ),
    rendererModule: wasm(
      "@myriaddreamin/typst-ts-renderer",
      "typst_ts_renderer_bg.wasm",
    ),
    fontBlobs: readdirSync("apps/web/public/fonts")
      .filter((name) => /\.(otf|ttf)$/.test(name))
      .map(
        (name) => new Uint8Array(readFileSync(`apps/web/public/fonts/${name}`)),
      ),
  });
  const result = await engine.render(
    {
      kind: "project",
      main: "/main.typ",
      files: [
        {
          path: "/main.typ",
          text: '= Main *heading*\n\nBody text.\n\n#include "/chapter.typ"\n#table(columns: 2, table.header([Name], [Value]), [A], [42])',
        },
        {
          path: "/chapter.typ",
          text: "#heading(level: 2)[Generated]\n\nA paragraph.",
        },
      ],
    },
    { sourceMap: true },
  );
  expect(result.ok).toBe(true);
  expect(result.sourceMap?.document?.headings).toEqual([
    { text: "Main heading", level: 1 },
    { text: "Generated", level: 2 },
  ]);
  expect(result.sourceMap?.document?.tables[0]).toMatchObject({
    columns: 2,
    supported: true,
    cells: [
      { text: "Name", header: true },
      { text: "Value", header: true },
      { text: "A", header: false },
      { text: "42", header: false },
    ],
  });
}, 60_000);
