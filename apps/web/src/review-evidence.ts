import { sha256Hex } from "@galley/collab";
import { isReservedProjectPath } from "@galley/shared";
import {
  importedValue,
  uniquePassage,
  type Evidence,
  type Workbench,
  type WorkbenchFile,
} from "./document-workbench.js";
import type { WorkbenchAnchorRange } from "./workbench-anchors.js";

export type ResolveAnchor = (anchor: string) => WorkbenchAnchorRange | null;

function locate(
  files: WorkbenchFile[],
  path: string,
  text: string,
  resolve?: ResolveAnchor,
  anchor?: string,
): WorkbenchAnchorRange | null {
  if (!text.trim()) return null;
  if (anchor) {
    const range = resolve?.(anchor);
    const file = files.find((f) => f.fileId === range?.fileId);
    return range &&
      range.text === text &&
      file?.path === range.path &&
      file.text.slice(range.from, range.to) === text
      ? range
      : null;
  }
  const matches = files.filter((f) => f.path === path);
  const file = matches[0];
  if (matches.length !== 1 || !file || !uniquePassage(file.text, text))
    return null;
  const from = file.text.indexOf(text);
  return { fileId: file.fileId, path, from, to: from + text.length, text };
}

/** Pure projection. A source change need not change the particular linked scalar. */
export function datasetImpact(
  data: Workbench,
  files: WorkbenchFile[],
  resolve?: ResolveAnchor,
) {
  function target(item: {
    id: string;
    targetPath: string;
    passage: string;
    targetAnchor?: string;
  }) {
    return {
      item,
      range: locate(
        files,
        item.targetPath,
        item.passage,
        resolve,
        item.targetAnchor,
      ),
    };
  }
  const claims = data.evidence.map(target);
  const open = data.reviews.filter((r) => r.state === "open").map(target);
  return data.bindings.map((binding) => {
    const sources = files.filter((f) => f.path === binding.sourcePath);
    const source = sources.length === 1 ? sources[0] : undefined;
    let value: string | undefined;
    if (source) {
      try {
        value = importedValue(source.text, source.path, binding.selector);
      } catch {
        /* Missing selectors and malformed data both require manual review. */
      }
    }
    const range = locate(files, binding.targetPath, binding.passage);
    function overlaps({ item, range: other }: ReturnType<typeof target>) {
      if (!range || !other)
        return (
          item.targetPath === binding.targetPath &&
          item.passage === binding.passage
        );
      return (
        range.fileId === other.fileId &&
        range.from < other.to &&
        range.to > other.from
      );
    }
    return {
      binding,
      range,
      value,
      status:
        value === undefined
          ? "Unavailable"
          : value !== binding.value
            ? "Value changed"
            : source?.text !== binding.sourceVersion
              ? "Unrelated change"
              : "Unchanged",
      evidence: claims.filter(overlaps).map((c) => c.item.id),
      reviews: open.filter(overlaps).map((c) => c.item.id),
    };
  });
}

function lineAt(file: WorkbenchFile, from: number) {
  return file.text.slice(0, from).split("\n").length;
}

export function evidenceCandidate(
  item: Evidence,
  files: WorkbenchFile[],
  resolve?: ResolveAnchor,
) {
  if (!item.reviewed) return null;
  const claim = locate(
    files,
    item.targetPath,
    item.passage,
    resolve,
    item.targetAnchor,
  );
  const source = locate(
    files,
    item.sourcePath,
    item.excerpt,
    resolve,
    item.sourceAnchor,
  );
  if (
    !source ||
    !claim ||
    isReservedProjectPath(source.path) ||
    isReservedProjectPath(claim.path)
  )
    return null;
  const origin = files.find((f) => f.fileId === source.fileId);
  const target = files.find((f) => f.fileId === claim.fileId);
  if (!origin || !target || origin.text !== item.sourceVersion) return null;
  return {
    id: item.id,
    claim: claim.text,
    excerpt: source.text,
    path: source.path,
    line: lineAt(origin, source.from),
    target: claim.path,
    targetLine: lineAt(target, claim.from),
    sourceVersion: item.sourceVersion,
  };
}
type Candidate = NonNullable<ReturnType<typeof evidenceCandidate>>;

export const maxPdfBytes = 64 * 1024 * 1024;
export async function pdfDigest(bytes: Uint8Array) {
  if (
    bytes.length > maxPdfBytes ||
    new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
  )
    throw new Error("Choose a PDF up to 64 MiB.");
  return sha256Hex(bytes);
}

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export async function evidenceEdition(
  pdfHash: string,
  data: Workbench,
  files: WorkbenchFile[],
  approvals: ReadonlyMap<string, Candidate>,
  resolve?: ResolveAnchor,
) {
  if (!/^[a-f0-9]{64}$/.test(pdfHash) || !approvals.size)
    throw new Error("Choose a PDF and approve public excerpts first.");
  // A checkbox approves the exact displayed entry. A subsequent edit invalidates it.
  const entries = data.evidence
    .filter((item) => approvals.has(item.id))
    .map((item) => {
      const current = evidenceCandidate(item, files, resolve);
      if (
        !current ||
        JSON.stringify(current) !== JSON.stringify(approvals.get(item.id))
      )
        throw new Error("Evidence changed. Check approvals again.");
      return current;
    });
  if (entries.length !== approvals.size)
    throw new Error("Evidence removed. Check approvals again.");
  const cards = await Promise.all(
    entries.map(async (e) =>
      [
        "<article><h2>" +
          escape(e.target) +
          " · line " +
          e.targetLine +
          "</h2>",
        "<blockquote>" + escape(e.claim) + "</blockquote>",
        "<h3>" + escape(e.path) + " · line " + e.line + "</h3>",
        "<blockquote>" + escape(e.excerpt) + "</blockquote>",
        "<p>Author reviewed · approved for publication</p><p>Source revision (SHA-256) <code>" +
          (await sha256Hex(new TextEncoder().encode(e.sourceVersion))) +
          "</code></p></article>",
      ].join("\n"),
    ),
  );
  return [
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Evidence edition</title>',
    "<style>body{font:1rem/1.6 system-ui;max-width:48rem;padding:1rem;margin:auto;overflow-wrap:anywhere}blockquote{white-space:pre-wrap}article{border-top:1px solid}</style>",
    "<h1>Evidence edition</h1><p>Author-selected quotations. Review records do not establish truth. The digest checks the chosen PDF bytes only.</p>",
    '<p>PDF SHA-256 <code id="digest">' + pdfHash + "</code></p>",
    '<label>Check a local PDF <input id="pdf" type="file" accept=".pdf"></label><p role="status" id="status">PDF not checked</p>',
    ...cards,
    "<script>",
    'document.getElementById("pdf").onchange=async function(){',
    'const file=this.files[0], status=document.getElementById("status");status.textContent="Checking PDF…";',
    "try{if(!file||file.size>" + maxPdfBytes + ") throw Error();",
    'const bytes=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());',
    'const actual=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");',
    'if(file===this.files[0])status.textContent=actual===document.getElementById("digest").textContent?"PDF matches":"PDF mismatch";',
    '}catch{if(file===this.files[0])status.textContent="Cannot check PDF here";}};',
    "</script></html>",
  ].join("\n");
}
