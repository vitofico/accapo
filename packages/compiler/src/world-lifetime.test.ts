import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { TypstCompileWorld } from "@myriaddreamin/typst-ts-web-compiler";
import { TypstWorld } from "@myriaddreamin/typst.ts/compiler";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { TypstEngine } from "./typst-engine.js";

const require = createRequire(import.meta.url);
let engine: TypstEngine;

beforeAll(async () => {
  const wasm = (pkg: string, file: string) =>
    new Uint8Array(readFileSync(join(dirname(require.resolve(pkg)), file)));
  engine = await TypstEngine.create({
    compilerModule: wasm(
      "@myriaddreamin/typst-ts-web-compiler",
      "typst_ts_web_compiler_bg.wasm",
    ),
    rendererModule: wasm(
      "@myriaddreamin/typst-ts-renderer",
      "typst_ts_renderer_bg.wasm",
    ),
  });
}, 60_000);

afterEach(() => vi.restoreAllMocks());

const project = (text: string) => ({
  kind: "project" as const,
  main: "/main.typ",
  files: [
    { path: "/main.typ", text: '#include "section.typ"' },
    { path: "/section.typ", text },
  ],
});

it("releases every WASM snapshot across repeated edits, failed checks and PDF exports", async () => {
  const free = vi.spyOn(TypstCompileWorld.prototype, "free");
  const artifact = vi.spyOn(TypstCompileWorld.prototype, "get_artifact");
  for (let i = 0; i < 32; i++) {
    const checked = await engine.check(project("= Revision " + i));
    expect(checked.ok).toBe(true);
    expect(checked.pageCount).toBe(1);
    expect(checked.artifact).toBeDefined();
    expect(free).toHaveBeenCalledTimes(i + 1);
  }
  const bad = project("#let x =");
  const failed = await engine.check(bad);
  expect(failed.ok).toBe(false);
  expect(failed.diagnostics[0]?.severity).toBe("error");
  expect((await engine.export(bad)).diagnostics).toEqual(failed.diagnostics);
  const pdf = await engine.export("= Standalone");
  expect(new TextDecoder().decode(pdf.pdf?.slice(0, 5))).toBe("%PDF-");
  expect(artifact).toHaveBeenCalledTimes(35);
  expect(free).toHaveBeenCalledTimes(35);
});

it("frees the world before propagating a thrown error or rejected promise", async () => {
  const free = vi.spyOn(TypstCompileWorld.prototype, "free");
  const failure = new Error("artifact unavailable");
  vi.spyOn(TypstWorld.prototype, "vector").mockImplementationOnce(() => {
    throw failure;
  });
  await expect(engine.render("first")).rejects.toBe(failure);
  expect(free).toHaveBeenCalledTimes(1);
  vi.spyOn(TypstWorld.prototype, "pdf").mockRejectedValueOnce(failure);
  await expect(engine.export("second")).rejects.toBe(failure);
  expect(free).toHaveBeenCalledTimes(2);
  expect((await engine.render("third")).ok).toBe(true);
  expect(free).toHaveBeenCalledTimes(3);
});

it("releases a failed metadata query without invalidating the proof", async () => {
  const free = vi.spyOn(TypstCompileWorld.prototype, "free");
  const query = vi
    .spyOn(TypstWorld.prototype, "query")
    .mockRejectedValueOnce(new Error("query unavailable"));
  const rendered = await engine.render(project("= Chapter"), {
    sourceMap: true,
  });
  expect(rendered.ok).toBe(true);
  expect(query).toHaveBeenCalledOnce();
  expect(free).toHaveBeenCalledOnce();
});

it("queries the proof's compiled snapshot once and releases it after navigation", async () => {
  const free = vi.spyOn(TypstCompileWorld.prototype, "free");
  const compile = vi.spyOn(TypstWorld.prototype, "compile");
  const proof = vi.fn(() => expect(free).not.toHaveBeenCalled());
  const rendered = await engine.render(project("= Chapter"), {
    sourceMap: true,
    onProof: proof,
  });
  expect(proof).toHaveBeenCalledOnce();
  expect(rendered.sourceMap?.document?.headings).toHaveLength(1);
  expect(compile).not.toHaveBeenCalled();
  expect(free).toHaveBeenCalledOnce();
});
