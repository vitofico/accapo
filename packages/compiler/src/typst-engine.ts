/**
 * `TypstEngine` — the framework-agnostic typst.ts binding behind
 * `@galley/compiler` (docs/compiler.md, ADR-0001).
 *
 * It turns a Typst source string into `check` (diagnostics + page count),
 * `render` (SVG for the live preview), or `export` (PDF). It imports typst.ts
 * but NOT the WASM/font bytes — those are injected, so the same engine runs in a
 * browser Web Worker (assets fetched as bundled URLs) and in Node tests (assets
 * read from disk). No React, no DOM ownership.
 *
 * `check` only needs the compiler WASM (diagnostics are font-free); `render` /
 * `export` / page-count use the renderer WASM, and `render` needs fonts to draw
 * real glyphs.
 */

import {
  CompileFormatEnum,
  createTypstCompiler,
} from "@myriaddreamin/typst.ts/compiler";
import { createTypstRenderer } from "@myriaddreamin/typst.ts/renderer";
import { initOptions } from "@myriaddreamin/typst.ts";
import type { BeforeBuildFn } from "@myriaddreamin/typst.ts";
import type {
  CheckResult,
  CompileInput,
  Diagnostic,
  ExportResult,
  PreviewSourceMap,
  ProjectInput,
  RenderResult,
  RenderedPage,
} from "@galley/shared";
import {
  isProjectInput,
  computeCompileArtifact,
  TYPST_VECTOR_MIME,
} from "@galley/shared";
import {
  normalizeDiagnostics,
  normalizeProjectDiagnostics,
} from "./diagnostics.js";
import { packageRegistryBeforeBuild } from "./package-registry-bridge.js";
import type { PackageResolver } from "./package-resolver.js";
import { documentStructure } from "./document-structure.js";
import {
  buildPreviewSourceMap,
  alignLeavesToRuns,
  parseAstTextLeaves,
  parseSvgTextRuns,
  type AstTextLeaf,
  orderFilesByDocumentOrder,
} from "./preview-source-map.js";

const MAIN_PATH = "/main.typ";

/** Project file paths are absolute; typst.ts wants a consistent leading slash. */
function canonicalizePath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/** A WASM module as bytes, or a (possibly async) provider of them. */
export type ModuleSource =
  | Uint8Array
  | ArrayBuffer
  | (() => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer>);

export interface TypstEngineOptions {
  /** typst compiler WASM (required) — `check` needs only this. */
  compilerModule: ModuleSource;
  /** typst renderer WASM — required for `render`, `export`, and page counts. */
  rendererModule?: ModuleSource;
  /**
   * URL prefix where the default typst **text** fonts are served (e.g. `/fonts/`),
   * trailing slash optional. typst.ts 0.7 bundles NO fonts in the WASM — without
   * this the compiler lays text out with empty glyphs and the preview renders
   * blank. When set, the default text-font set (Libertinus/NewCM/DejaVuMono) is
   * fetched from `<fontAssetPrefix><file>` at init (offline-first: the app serves
   * these locally, never a CDN). Omitted in Node tests/diagnostics-only paths,
   * where glyph rendering isn't exercised.
   */
  fontAssetPrefix?: string;
  /**
   * Raw font files (bytes) to register at init — the Node counterpart to
   * `fontAssetPrefix` (which fetches over HTTP and so can't run in a server-less
   * Node test). Used by the examples compile gate to load the SAME font set the
   * browser serves from `/fonts/` (incl. the NewCMMath math font), so math-mode
   * documents compile and render with real glyphs instead of erroring with
   * "no font could be found". Mutually exclusive with `fontAssetPrefix` in
   * practice; if both are given, both sets are registered.
   */
  fontBlobs?: Uint8Array[];
  /**
   * Optional ADR-0014 package resolver. When supplied, `@preview/…` imports
   * resolve through it (roadmap #3, server-side compile). When omitted, package
   * imports stay **fail-closed** — typst.ts is left with no registry, so the
   * single-file/browser path is byte-for-byte unchanged.
   */
  packageResolver?: PackageResolver;
}

function asProvider(
  src: ModuleSource,
): () => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer> {
  return typeof src === "function" ? src : () => src;
}

// typst.ts's renderer types are loose around sessions; isolate the casts here.
interface RendererLike {
  init(opts: { getModule: () => unknown }): Promise<void>;
  runWithSession<T>(fn: (session: unknown) => Promise<T>): Promise<T>;
  manipulateData(opts: {
    renderSession: unknown;
    action: string;
    data: Uint8Array;
  }): void;
  retrievePagesInfoFromSession(
    session: unknown,
  ): Array<{ width?: number; height?: number }>;
  renderSvg(opts: { renderSession: unknown }): Promise<string>;
}

export class TypstEngine {
  private renderer: RendererLike | null = null;
  private projectFontKey = "";
  private loadedFiles = new Map<string, string | Uint8Array>();
  private loadedMain = "";
  // Keep the parsed leaves instead of the verbose getAst dump. File order,
  // rendered geometry and alignment are always rebuilt for the current proof.
  private readonly astCache = new Map<string, { text: string; leaves: AstTextLeaf[] }>();
  private async leavesForSource(path: string, text: string): Promise<AstTextLeaf[]> {
    const cached = this.astCache.get(path);
    if (cached?.text === text) return cached.leaves;
    const leaves = parseAstTextLeaves(await this.compiler.getAst(path), path, text);
    this.astCache.set(path, { text, leaves });
    return leaves;
  }
  private readonly fontHashes = new WeakMap<Uint8Array, Promise<string>>();

  private constructor(
    private compiler: ReturnType<typeof createTypstCompiler>,
    private readonly options: TypstEngineOptions,
    private readonly rendererModule: ModuleSource | undefined,
  ) {}

  static async create(options: TypstEngineOptions): Promise<TypstEngine> {
    const compiler = createTypstCompiler();
    // The default typst.ts loader waits for WASM initialization before it
    // starts any font downloads. Resolve the same pinned list and overlap
    // downloads instead. Keep the extra buffers local to this initialization.
    let getModule = asProvider(options.compilerModule);
    let fonts = options.fontBlobs ?? [];
    if (options.fontAssetPrefix) {
      const urls = initOptions._resolveAssets({
        assets: ["text"],
        assetUrlPrefix: options.fontAssetPrefix,
      });
      const [wasm, bundled] = await Promise.all([
        getModule(),
        Promise.all(urls.map(async (url) => {
          const response = await fetch(url);
          if (!response.ok) throw new Error("Bundled compiler font unavailable");
          return new Uint8Array(await response.arrayBuffer());
        })),
      ]);
      getModule = () => wasm;
      fonts = [...bundled, ...fonts];
    }

    // Always opt out of typst.ts's default CDN loader, including font-free
    // checks. Register the bundled fonts before any project-specific fonts.
    const beforeBuild: BeforeBuildFn[] = [
      initOptions.loadFonts(fonts, { assets: false }),
      ...(options.packageResolver
        ? packageRegistryBeforeBuild(options.packageResolver)
        : []),
    ];
    await compiler.init({ getModule, beforeBuild });
    return new TypstEngine(compiler, options, options.rendererModule);
  }

  private async prepareProjectFonts(input: CompileInput): Promise<void> {
    const fonts = isProjectInput(input)
      ? (input.binaryFiles ?? []).filter((f) =>
          /\.(?:otf|ttf|ttc)$/i.test(f.path),
        )
      : [];
    const keys = await Promise.all(
      fonts.map(async (f) => {
        let digest = this.fontHashes.get(f.bytes);
        if (!digest) {
          digest = computeCompileArtifact(f.bytes).then((a) => a.hash);
          this.fontHashes.set(f.bytes, digest);
        }
        return `${f.path}:${await digest}`;
      }),
    );
    const key = keys.join("\n");
    if (key === this.projectFontKey) return;
    // Rebuild instead of accumulating fonts across projects (or retaining a removed font).
    const fresh = await TypstEngine.create({
      ...this.options,
      fontBlobs: [
        ...(this.options.fontBlobs ?? []),
        ...fonts.map((f) => f.bytes),
      ],
    });
    this.compiler = fresh.compiler;
    this.loadedFiles.clear();
    this.loadedMain = "";
    this.projectFontKey = key;
  }

  private async ensureRenderer(): Promise<RendererLike> {
    if (this.renderer) return this.renderer;
    if (!this.rendererModule) {
      throw new Error("TypstEngine: renderer module was not provided");
    }
    const renderer = createTypstRenderer() as unknown as RendererLike;
    await renderer.init({ getModule: asProvider(this.rendererModule) });
    this.renderer = renderer;
    return renderer;
  }

  /**
   * Load a project's files into typst.ts's virtual filesystem and return its
   * main path. Changed manifests reset the VFS; unchanged manifests remap only
   * changed content. Missing paths cannot survive across inputs (ADR-0013). `inputs:{}` at
   * compile time likewise clears any prior `sys.inputs`.
   */
  private loadProject(input: ProjectInput): string {
    const main = canonicalizePath(input.main);
    const next = new Map<string, string | Uint8Array>([
      ...input.files.map((f) => [canonicalizePath(f.path), f.text] as const),
      ...(input.binaryFiles ?? []).map(
        (f) => [canonicalizePath(f.path), f.bytes] as const,
      ),
    ]);
    // A changed manifest is an explicit reset boundary: renames, removals,
    // text/binary replacements, main changes and font rebuilds cannot leak files.
    const reset =
      main !== this.loadedMain ||
      next.size !== this.loadedFiles.size ||
      [...next.keys()].some(
        (path) =>
          !this.loadedFiles.has(path) ||
          typeof next.get(path) !== typeof this.loadedFiles.get(path),
      );
    if (reset) {
      this.compiler.resetShadow();
      this.astCache.clear();
    }
    for (const [path, content] of next) {
      if (!reset && this.loadedFiles.get(path) === content) continue;
      if (typeof content === "string") this.compiler.addSource(path, content);
      else this.compiler.mapShadow(path, content);
    }
    this.loadedFiles = next;
    this.loadedMain = main;
    return main;
  }

  private loadStandalone(text: string): void {
    this.compiler.resetShadow();
    this.loadedFiles.clear();
    this.loadedMain = "";
    this.astCache.clear();
    this.compiler.addSource(MAIN_PATH, text);
  }

  private async compileVector(
    input: CompileInput,
  ): Promise<{ result?: Uint8Array; diagnostics?: unknown }> {
    await this.prepareProjectFonts(input);
    if (isProjectInput(input)) {
      const mainFilePath = this.loadProject(input);
      return this.compiler.compile({
        mainFilePath,
        format: CompileFormatEnum.vector,
        diagnostics: "full",
        inputs: {},
      });
    }
    // Single-file path. `resetShadow()` first so a prior project compile's VFS
    // files (e.g. /lib.typ) can't leak into this single-file compile (ADR-0013).
    this.loadStandalone(input);
    return this.compiler.compile({
      mainFilePath: MAIN_PATH,
      format: CompileFormatEnum.vector,
      diagnostics: "full",
    });
  }

  /** Normalize raw diagnostics against the right source(s) for this input. */
  private normalize(input: CompileInput, raw: unknown): Diagnostic[] {
    if (isProjectInput(input)) {
      const filesByPath = new Map(
        input.files.map((f) => [canonicalizePath(f.path), f.text]),
      );
      return normalizeProjectDiagnostics(raw, filesByPath);
    }
    return normalizeDiagnostics(raw, input);
  }

  /** Diagnostics + page count. Cheap; the agent loop's per-iteration call. */
  async check(input: CompileInput): Promise<CheckResult> {
    const start = performance.now();
    const res = await this.compileVector(input);
    const diagnostics = this.normalize(input, res.diagnostics);
    const compiled = res.result instanceof Uint8Array;
    const ok = compiled && !diagnostics.some((d) => d.severity === "error");
    let pageCount: number | null = null;
    if (ok && this.rendererModule && res.result) {
      try {
        pageCount = await this.countPages(res.result);
      } catch {
        pageCount = null; // page count is best-effort; never fail a clean check
      }
    }
    // Describe the compiled artifact (the Typst vector IR `check` emits) when a
    // build genuinely produced bytes — size + sha256, never the bytes. Omitted
    // on a failed/empty compile (no bytes to describe). Best-effort: a hashing
    // failure must never turn a clean check into a failed one.
    let artifact: CheckResult["artifact"];
    if (ok && res.result instanceof Uint8Array) {
      try {
        artifact = await computeCompileArtifact(res.result, TYPST_VECTOR_MIME);
      } catch {
        artifact = undefined;
      }
    }
    return {
      ok,
      diagnostics,
      pageCount,
      durationMs: performance.now() - start,
      ...(artifact !== undefined ? { artifact } : {}),
    };
  }

  private async countPages(vector: Uint8Array): Promise<number> {
    const renderer = await this.ensureRenderer();
    return renderer.runWithSession(async (session) => {
      renderer.manipulateData({
        renderSession: session,
        action: "reset",
        data: vector,
      });
      const pages = renderer.retrievePagesInfoFromSession(session);
      return Array.isArray(pages) ? pages.length : 0;
    });
  }

  /**
   * SVG pages for the live preview.
   *
   * `opts.sourceMap` (default off) opts into the forward source→preview index
   * (#11.3): when set, the engine ALSO derives a best-effort `sourceMap` from the
   * AST source ranges + the rendered SVG and attaches it to the result. It is
   * purely additive — when the flag is absent the result shape and all
   * rendering are byte-for-byte unchanged, and even when set the
   * index build is fail-soft (a throw/empty index never affects the SVG output).
   */
  async render(
    input: CompileInput,
    opts?: {
      sourceMap?: boolean;
      onProof?: (proof: RenderResult) => void;
      continueNavigation?: () => Promise<boolean>;
    },
  ): Promise<RenderResult> {
    const start = performance.now();
    const res = await this.compileVector(input);
    const diagnostics = this.normalize(input, res.diagnostics);
    if (!(res.result instanceof Uint8Array)) {
      return {
        ok: false,
        diagnostics,
        pages: [],
        durationMs: performance.now() - start,
      };
    }
    const vector = res.result;
    const renderer = await this.ensureRenderer();
    const { svg, info } = await renderer.runWithSession(async (session) => {
      renderer.manipulateData({
        renderSession: session,
        action: "reset",
        data: vector,
      });
      const svg = await renderer.renderSvg({ renderSession: session });
      const info = renderer.retrievePagesInfoFromSession(session);
      return { svg, info };
    });
    // MVP: typst renders all pages into one <svg>; surface it as a single page
    // with the first page's geometry. Per-page splitting can come later.
    const first = Array.isArray(info) ? info[0] : undefined;
    const pages: RenderedPage[] = [
      {
        index: 0,
        widthPt: first?.width ?? 0,
        heightPt: first?.height ?? 0,
        svg,
      },
    ];
    // The REAL page count comes from the renderer's per-page info (one entry
    // per document page) — `pages.length` is always 1 here (the combined-SVG
    // MVP entry above), which is a lie for a multi-page document (#20.2).
    const pageCount =
      Array.isArray(info) && info.length > 0 ? info.length : pages.length;
    const proof: RenderResult = {
      ok: true,
      diagnostics,
      pages,
      pageCount,
      durationMs: performance.now() - start,
    };
    // Deliver complete proof bytes before optional navigation analysis. The
    // engine remains leased until analysis completes; newer jobs cannot mutate
    // the VFS while its AST is being inspected.
    opts?.onProof?.(proof);
    if (opts?.continueNavigation && !(await opts.continueNavigation())) return proof;
    const sourceMap = opts?.sourceMap
      ? await this.tryBuildSourceMap(input, svg, info, opts.continueNavigation)
      : undefined;
    if (sourceMap === null) return proof; // cancelled during project extraction
    let document: PreviewSourceMap["document"];
    if (opts?.sourceMap) {
      if (opts.continueNavigation && !(await opts.continueNavigation())) return proof;
      try {
        document = await this.compiler.runWithWorld({ mainFilePath: isProjectInput(input) ? canonicalizePath(input.main) : MAIN_PATH, inputs: {} }, async world => {
          const compiled = await world.compile();
          if (compiled.hasError) return undefined;
          return documentStructure(await world.query({ selector: "heading" }), await world.query({ selector: "table" }));
        });
      } catch { /* Optional metadata never invalidates a successful visual proof. */ }
    }
    const navigation = document ? {
      ...(sourceMap ?? { entries: [], pages: (info ?? []).map(page => ({ widthPt: page.width ?? 0, heightPt: page.height ?? 0 })) }),
      document,
    } : sourceMap;
    return {
      ...proof,
      durationMs: performance.now() - start,
      ...(navigation ? { sourceMap: navigation } : {}),
    };
  }

  /**
   * Best-effort forward index build (#11.3, B14). Asks the compiler for the AST
   * of the just-compiled source(s) and aligns it with the rendered SVG. Fully
   * fail-soft: any error (or an empty index) yields `undefined`, so the preview
   * degrades to exactly its default behavior. Never throws.
   *
   * For a single-file input, only the main AST is parsed (byte-for-byte the prior
   * behavior — no `filePath` on entries). For a multi-file project (B14 reverse
   * navigation), the AST of EVERY file is parsed and each entry is stamped with
   * its originating file path, so a click on rendered content from an imported
   * file resolves to that file. The main file is parsed first so its leaves lead
   * the positional zip (matching document reading order for the common case).
   */
  private async tryBuildSourceMap(
    input: CompileInput,
    svg: string,
    info: Array<{ width?: number; height?: number }>,
    continueNavigation?: () => Promise<boolean>,
  ): Promise<PreviewSourceMap | undefined | null> {
    try {
      const pages = (Array.isArray(info) ? info : []).map((p) => ({
        widthPt: p.width ?? 0,
        heightPt: p.height ?? 0,
      }));
      let map: PreviewSourceMap;
      if (isProjectInput(input)) {
        const mainPath = canonicalizePath(input.main);
        // DOCUMENT reading order (fix/preview-backref): the anchored aligner zips
        // the concatenated leaf stream against the document-ordered SVG runs, so
        // the files must be concatenated in the order their content renders —
        // following the `#include` chain from main, NOT the project's arbitrary
        // file-list order (which scrambles the cross-file backbone). Each AST is
        // fetched from the VFS `compileVector` already populated; a per-file getAst
        // failure is tolerated (that file simply contributes no leaves).
        const ordered = orderFilesByDocumentOrder(mainPath, input.files);
        // SEQUENTIAL, not Promise.all: the typst.ts compiler is a single WASM
        // instance, so concurrent `getAst` calls into it could interleave unsafely.
        const leaves: AstTextLeaf[] = [];
        let checkpoint = performance.now();
        for (const f of ordered) {
          try {
            const fileLeaves = await this.leavesForSource(canonicalizePath(f.path), f.text);
            for (const leaf of fileLeaves) leaves.push(leaf);
          } catch {
            // Skip just this file if extraction fails.
          }
          // WASM getAst is synchronous. After a costly file, let a queued
          // edit cancel the remaining files or SVG scan. Avoid a task per file.
          if (continueNavigation && performance.now() - checkpoint >= 8) {
            if (!(await continueNavigation())) return null;
            checkpoint = performance.now();
          }
        }
        map = alignLeavesToRuns(leaves, parseSvgTextRuns(svg), pages);
      } else {
        const ast = await this.compiler.getAst(MAIN_PATH);
        // Single-file input IS the source string; pass it for text-anchored
        // alignment (fix/preview-backlink).
        const sourceText = typeof input === "string" ? input : "";
        map = buildPreviewSourceMap(ast, svg, pages, sourceText);
      }
      return map.entries.length > 0 ? map : undefined;
    } catch {
      return undefined; // index is an enhancement; never fail a clean render
    }
  }

  /** PDF bytes for download. */
  async export(input: CompileInput): Promise<ExportResult> {
    await this.prepareProjectFonts(input);
    let mainFilePath: string;
    let compileOpts: {
      mainFilePath: string;
      format: CompileFormatEnum.pdf;
      diagnostics: "full";
      inputs?: Record<string, string>;
    };
    if (isProjectInput(input)) {
      mainFilePath = this.loadProject(input);
      compileOpts = {
        mainFilePath,
        format: CompileFormatEnum.pdf,
        diagnostics: "full",
        inputs: {},
      };
    } else {
      // Single-file path. `resetShadow()` first so a prior project compile's VFS
      // files (e.g. /lib.typ) can't leak into this single-file compile (ADR-0013).
      this.loadStandalone(input);
      compileOpts = {
        mainFilePath: MAIN_PATH,
        format: CompileFormatEnum.pdf,
        diagnostics: "full",
      };
    }
    const res = await this.compiler.compile(compileOpts);
    const diagnostics = this.normalize(input, res.diagnostics);
    const pdf = res.result instanceof Uint8Array ? res.result : null;
    return { ok: pdf !== null, diagnostics, pdf };
  }
}
