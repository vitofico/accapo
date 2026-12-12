import { it, expect, vi } from "vitest";
import { CollabProject } from "@galley/collab";
import type { Compiler } from "@galley/compiler";
import { pruneResolvedBinaries, pendingHashes } from "./binary-files.js";
import { buildRecoveryBackup, collectBackupHistory } from "./project-backup.js";
import { buildRasterExport } from "./export-raster.js";
import { StyleCompiler } from "./style-compiler.js";
import { windowSeams } from "./components/VirtualPreviewPages.js";
import { createPageSanitizer } from "./components/proof-fragments.js";
const human = { kind: "human", userId: "author" } as const;
const pages = (n: number) =>
  '<svg viewBox="0 0 600 800"><defs></defs>' +
  Array.from(
    { length: n },
    (_, i) =>
      '<g class="typst-page" transform="translate(0, ' +
      i * 800 +
      ')" data-page-width="600" data-page-height="800"><g>label' +
      i +
      "</g></g>",
  ).join("") +
  "</svg>";
it("flattens file text only once for a displayed revision and its compile view", () => {
  const project = new CollabProject();
  const ids = project.seedIfPristine(
    Array.from({ length: 200 }, (_, i) => ({
      path: "/" + i + ".typ",
      text: "body",
    })),
    "/0.typ",
    human,
  )!;
  project.fileText(ids[19]!)!.insert(1, "a");
  const spy = vi.spyOn(project, "getFile");
  const view = project.snapshot();
  expect(project.toProjectInput(view)?.files.length).toBe(200);
  expect(spy).toHaveBeenCalledTimes(200);
  project.setMain(ids[1]!, human);
  expect(project.toProjectInput()?.main).toBe("/1.typ");
  project.destroy();
});
it("reuses sanitized pages within one prelude, falls back on malformed input and keeps virtual seams", () => {
  const sanitize = vi.fn((value: string) => value);
  const factory = createPageSanitizer(sanitize, true);
  const original = pages(40);
  expect(factory(original)).toBe(original);
  sanitize.mockClear();
  const changed = original.replace("label20", "other");
  expect(factory(changed)).toBe(changed);
  expect(sanitize).toHaveBeenCalledTimes(2);
  sanitize.mockClear();
  factory(original.replace("<defs>", "<defs>gloss"));
  expect(sanitize).toHaveBeenCalledTimes(41);
  factory("unknown");
  expect(sanitize).toHaveBeenLastCalledWith("unknown");
  const geometry = Array.from({ length: 40 }, (_, i) => ({ y: i * 800 }));
  expect(windowSeams(geometry, [0, 2])).toEqual([800, 1600]);
  expect(windowSeams(geometry, [19, 21])).toEqual([15200, 16000, 16800]);
  expect(windowSeams(geometry, [38, 39])).toEqual([30400, 31200]);
});
it("retains live aliases and lets restored pointers reload verified bytes", () => {
  const pointers = Array.from({ length: 10 }, (_, i) => ({
    hash: String(i),
    path: "/" + i,
    deleted: true,
  }));
  const cache = new Map(
    pointers.map((p) => [p.hash, new Uint8Array(10 * 1024 * 1024)]),
  );
  const live = { ...pointers[0]!, deleted: false, path: "/alias" };
  pruneResolvedBinaries([...pointers, live], cache);
  expect([...cache.keys()]).toEqual(["0"]);
  pruneResolvedBinaries(pointers, cache);
  expect(cache.size).toBe(0);
  expect(pendingHashes([live], cache)).toEqual(["0"]);
});
it("stops oversized backups before blob reads or loading remaining history", async () => {
  const project = new CollabProject();
  project.seedIfPristine(
    [{ path: "/main.typ", text: "body" }],
    "/main.typ",
    human,
  );
  for (let i = 0; i < 5; i++)
    project.createBinary(
      "/fig" + i + ".png",
      {
        type: "binary",
        mime: "image/png",
        hash: String(i).repeat(64),
        size: 30 * 1024 * 1024,
      },
      human,
    );
  const get = vi.fn(async () => undefined);
  await expect(buildRecoveryBackup(project.snapshot(), get)).rejects.toThrow(
    "limits",
  );
  expect(get).not.toHaveBeenCalled();
  const load = vi.fn(async (name: string) => ({
    name,
    tree: [{ path: "a", text: "a".repeat(300) }],
  }));
  await expect(
    collectBackupHistory(["a", "b", "c"], load, 500),
  ).rejects.toThrow("history");
  expect(load).toHaveBeenCalledTimes(2);
  project.destroy();
});
it("streams a range with original page names, stops on cancellation and bounds the browser buffer", async () => {
  const svg = pages(300);
  const rasterize = vi.fn(async () => new Uint8Array(1024 * 1024));
  const chunks: Uint8Array[] = [];
  await buildRasterExport(
    svg,
    { rasterize },
    {
      first: 31,
      last: 32,
      write: async (chunk) => {
        chunks.push(chunk);
      },
    },
  );
  expect(chunks).toHaveLength(3);
  expect(new TextDecoder().decode(chunks[0]?.slice(0, 11))).toBe("page-31.png");
  expect(chunks[2]).toHaveLength(1024);
  await expect(
    buildRasterExport(svg, { rasterize }, { bufferLimit: 1400000 }),
  ).rejects.toThrow("smaller");
  expect(rasterize).toHaveBeenCalledTimes(4);
  const abort = new AbortController();
  await expect(
    buildRasterExport(
      svg,
      { rasterize },
      { signal: abort.signal, write: async () => abort.abort() },
    ),
  ).rejects.toThrow();
  expect(rasterize).toHaveBeenCalledTimes(5);
});
it("retries initialization, reuses a style compiler and closes it even on late startup", async () => {
  const compiler = { dispose: vi.fn() } as unknown as Compiler;
  const init = vi
    .fn(async () => compiler)
    .mockRejectedValueOnce(new Error("not ready"));
  const lease = new StyleCompiler(init);
  await expect(lease.get()).rejects.toThrow("not ready");
  await lease.get();
  await lease.get();
  expect(init).toHaveBeenCalledTimes(2);
  lease.dispose();
  lease.dispose();
  const second = new StyleCompiler(init);
  const late = second.get();
  second.dispose();
  await expect(late).rejects.toThrow("closed");
  expect(compiler.dispose).toHaveBeenCalledTimes(2);
});
