import { parseSvgTextRuns } from "@galley/compiler";
import type { CompileInput, ProjectInput, RenderResult } from "@galley/shared";
import { sha256Hex, type ProjectSnapshot } from "@galley/collab";
import { verifyRecoveryBackup } from "./project-backup.js";
import { previewPageSizes } from "./components/preview-pages.js";
import { compileInputImportsPackages } from "./components/compile-input-packages.js";

export interface Rehearsal {
  issues: string[];
  warnings: string[];
  pages: number;
  fonts: string[];
  files: number;
  versions: number;
}

function compareTextAndGeometry(
  live: string,
  rebuilt: string,
  issues: string[],
) {
  const before = previewPageSizes(live),
    after = previewPageSizes(rebuilt);
  if (!before.length || !after.length)
    issues.push("Page geometry unavailable.");
  if (before.length !== after.length)
    issues.push(
      "Page count changed from " + before.length + " to " + after.length + ".",
    );
  const texts = (svg: string) => {
    const text = new Map<number, string>();
    for (const run of parseSvgTextRuns(svg))
      text.set(run.page, (text.get(run.page) ?? "") + run.text);
    return text;
  };
  const oldText = texts(live),
    newText = texts(rebuilt);
  if (!oldText.size || !newText.size)
    issues.push(
      "No selectable text to compare. Inspect image-only pages manually.",
    );
  after.forEach(({ widthPt, heightPt }, page) => {
    const old = before[page];
    if (!old) return;
    if (
      Math.abs(old.widthPt - widthPt) > 0.01 ||
      Math.abs(old.heightPt - heightPt) > 0.01
    )
      issues.push("Page " + (page + 1) + " has different dimensions.");
    if (
      (oldText.get(page) ?? "").normalize() !==
      (newText.get(page) ?? "").normalize()
    )
      issues.push("Page " + (page + 1) + " has different extracted text.");
  });
}

/** Consumes only transfer copies. No store or project mutation. */
export async function rehearse(
  tar: Uint8Array,
  view: ProjectSnapshot,
  live: string | null,
  render: (input: CompileInput) => Promise<RenderResult>,
): Promise<Rehearsal> {
  const issues: string[] = [],
    warnings: string[] = [],
    fonts: string[] = [];
  let pages = 0;
  const result = await verifyRecoveryBackup(
    tar,
    async (input) => {
      if (typeof input === "string")
        throw new Error("Missing archive metadata.");
      await compareInputs(input, view, issues, fonts);
      const packages = input.files
        .filter((f) => compileInputImportsPackages(f.text))
        .map((f) => f.path);
      if (packages.length)
        issues.push(
          "Local package resolution unavailable for " +
            packages.join(", ") +
            ". No files sent.",
        );
      const proof = await render(input);
      for (const diagnostic of proof.diagnostics) {
        const message =
          (diagnostic.path ?? input.main) + " — " + diagnostic.message;
        if (
          diagnostic.severity === "error" ||
          /unknown font|missing font|font family/i.test(diagnostic.message)
        )
          issues.push(message);
        else warnings.push(message);
      }
      const svg = proof.pages.map((page) => page.svg).join("\n");
      if (!proof.ok || !svg)
        issues.push("The archive did not compile locally.");
      else {
        pages = proof.pageCount ?? previewPageSizes(svg).length;
        if (!live)
          issues.push(
            "No current preview to compare. Resolve the live diagnostics and try again.",
          );
        else compareTextAndGeometry(live, svg, issues);
      }
      return {
        ok: proof.ok,
        pageCount: pages,
        diagnostics: proof.diagnostics,
        durationMs: proof.durationMs,
      };
    },
    { requireManifest: true },
  );
  return {
    issues,
    warnings,
    pages,
    fonts,
    files: result.files,
    versions: result.versions,
  };
}

async function compareInputs(
  input: ProjectInput,
  view: ProjectSnapshot,
  issues: string[],
  fonts: string[],
) {
  const path = (p: string) => (p.startsWith("/") ? p : "/" + p);
  const main = view.files.find(
    (f) => f.fileId === view.mainFileId && !f.deleted,
  );
  if (!main || path(input.main) !== path(main.path))
    issues.push("Different entrypoint " + input.main);
  if (view.duplicatePaths.length)
    issues.push("Resolve duplicate paths before verification.");
  const text = new Map(input.files.map((file) => [path(file.path), file.text]));
  for (const file of view.files.filter((f) => !f.deleted)) {
    if (text.get(path(file.path)) !== file.text)
      issues.push("Missing or different source " + file.path);
    text.delete(path(file.path));
  }
  for (const key of text.keys()) issues.push("Additional source " + key);
  const bytes = new Map(
    (input.binaryFiles ?? []).map((file) => [path(file.path), file.bytes]),
  );
  for (const key of bytes.keys())
    if (/\.(otf|ttf|ttc)$/i.test(key)) fonts.push(key);
  for (const file of (view.binaryFiles ?? []).filter((f) => !f.deleted)) {
    const value = bytes.get(path(file.path));
    if (
      !value ||
      value.length !== file.size ||
      (await sha256Hex(value)) !== file.hash
    )
      issues.push(
        "Missing or different " +
          (/\.(otf|ttf|ttc)$/i.test(file.path) ? "font " : "asset ") +
          file.path,
      );
    bytes.delete(path(file.path));
  }
  for (const key of bytes.keys()) issues.push("Additional asset " + key);
}
