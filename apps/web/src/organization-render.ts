import type { Compiler } from "@galley/compiler";
import type { ProjectInput, RenderResult } from "@galley/shared";
import {
  createServerCompiler,
  initCompiler,
  readServerUrlInputs,
} from "./compiler-assets.js";
import { compileInputImportsPackages } from "./components/compile-input-packages.js";
import {
  FALLBACK_REASON,
  PACKAGES_UNAVAILABLE_REASON,
  resolvePackageAwareTransport,
  serverConfigured,
  type CompileMode,
} from "./components/compiler-mode.js";
import { svgPageLayout } from "./export-raster.js";

const MAX_PAGES = 500;
const MAX_SVG_CHARS = 32 * 1024 * 1024;
class ProofError extends Error {}

function proof(result: RenderResult, original: boolean) {
  if (!result.ok || result.diagnostics.some((d) => d.severity === "error")) {
    throw new ProofError(
      original
        ? "Fix compilation errors in the current project before organizing it."
        : "The proposed organization does not compile. Try fewer changes.",
    );
  }
  // Both first-party compilers produce one complete SVG for the page stack.
  // Never count that single entry as a successful comparison of a whole book.
  const svg = result.pages.length === 1 ? result.pages[0]?.svg : undefined;
  if (
    !svg ||
    svg.length > MAX_SVG_CHARS ||
    (result.pageCount ?? 0) > MAX_PAGES
  ) {
    throw new ProofError(
      "The rendered document is missing or too large to compare safely.",
    );
  }
  const { groups } = svgPageLayout(svg, MAX_PAGES + 1);
  if (
    !svg.startsWith("<svg ") ||
    !svg.trimEnd().endsWith("</svg>") ||
    !groups.length ||
    groups.length > MAX_PAGES ||
    (result.pageCount !== undefined && result.pageCount !== groups.length) ||
    groups.some(
      ({ x, y, widthPt, heightPt }) =>
        ![x, y, widthPt, heightPt].every(Number.isFinite) ||
        widthPt <= 0 ||
        heightPt <= 0,
    )
  ) {
    throw new ProofError(
      "The compiler could not provide every page for comparison.",
    );
  }
  return { svg, count: groups.length };
}

// Ignore generated group tracking IDs only. Retain all visible vector detail,
// shared glyph definitions, link destinations and selectable text. Comparing
// SVG avoids both downsampling and injecting untrusted preview markup into DOM.
function withoutTrackingIds(svg: string) {
  return svg.replace(/(<g\b[^<>]*?) data-tid="[a-zA-Z0-9+/_=-]+"/g, "$1");
}

async function compare(
  compiler: Compiler,
  before: ProjectInput,
  after: ProjectInput,
  signal: AbortSignal,
): Promise<number> {
  const dispose = () => compiler.dispose();
  if (signal.aborted) {
    dispose();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", dispose, { once: true });
  try {
    const current = await compiler.render(before);
    signal.throwIfAborted();
    const a = proof(current, true);
    const proposed = await compiler.render(after);
    signal.throwIfAborted();
    const b = proof(proposed, false);
    const warnings = current.diagnostics.map((d) => d.message).sort();
    if (
      proposed.diagnostics.length !== warnings.length ||
      proposed.diagnostics
        .map((d) => d.message)
        .sort()
        .some((message, i) => message !== warnings[i])
    ) {
      throw new ProofError(
        "Compiler warnings changed. Review the project before organizing it.",
      );
    }
    if (a.count !== b.count) {
      throw new ProofError(
        `The proposed organization changes the page count from ${a.count} to ${b.count}.`,
      );
    }
    if (
      a.svg !== b.svg &&
      withoutTrackingIds(a.svg) !== withoutTrackingIds(b.svg)
    ) {
      throw new ProofError(
        "The rendered document changed. Try moving fewer files or extracting fewer sections.",
      );
    }
    return a.count;
  } finally {
    signal.removeEventListener("abort", dispose);
    if (!signal.aborted) dispose();
  }
}

/** Render both snapshots on the same isolated compiler. A visible Auto
 * transport fallback must restart the entire comparison on the server. */
export async function verifyOrganization(
  before: ProjectInput,
  after: ProjectInput,
  mode: CompileMode,
  signal: AbortSignal,
  onRoute?: (message: string) => void,
): Promise<number> {
  const inputs = readServerUrlInputs();
  const route = resolvePackageAwareTransport(
    mode,
    inputs,
    compileInputImportsPackages(before) || compileInputImportsPackages(after),
  );
  const unavailable = new Error(
    "Could not render both versions. Check the compiler and try again.",
  );
  try {
    signal.throwIfAborted();
    if (route.packagesUnavailable)
      throw new ProofError(PACKAGES_UNAVAILABLE_REASON);
    if (route.downgradeReason) onRoute?.(route.downgradeReason);
    if (route.transport === "worker") {
      try {
        return await compare(
          await initCompiler("local"),
          before,
          after,
          signal,
        );
      } catch (error) {
        if (
          error instanceof ProofError ||
          signal.aborted ||
          mode !== "auto" ||
          !serverConfigured(inputs)
        )
          throw error;
        onRoute?.(FALLBACK_REASON);
      }
    }
    signal.throwIfAborted();
    const server = createServerCompiler(inputs);
    if (!server) throw unavailable;
    return await compare(server, before, after, signal);
  } catch (error) {
    if (signal.aborted)
      throw new DOMException("Organization check cancelled.", "AbortError");
    throw error instanceof ProofError ? error : unavailable;
  }
}
