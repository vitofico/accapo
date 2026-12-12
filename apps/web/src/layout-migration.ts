import type { ProjectInput, RenderResult } from "@galley/shared";
import type { indexProofText } from "./proposal-change-location.js";

type Proof = ReturnType<typeof indexProofText>;
type Snapshot = { proof: Proof; result: RenderResult };
const MAX_ANCHORS = 300;

/** Match literal headings and labeled captions conservatively. Dynamic Typst,
 * duplicated labels and repeated text (including a TOC) stay unresolved. */
function anchors(input: ProjectInput) {
  const found = new Map<string, string>();
  for (const file of input.files) {
    if (!file.path.endsWith(".typ")) continue;
    for (const match of file.text.matchAll(/^.*$/gm)) {
      const line = match[0]!.trim();
      if (!line || line.startsWith("//")) continue;
      const label = /<[\p{L}\d_:-]+>$/u.exec(line)?.[0];
      const heading = /^=+\s+/.test(line);
      if (!label && !heading) continue;
      const body = line
        .slice(0, line.length - (label?.length ?? 0))
        .replace(/^=+\s+/, "")
        .trim();
      const key = label ?? body;
      let literal = body;
      if (!heading && label && (!body || /[#)\]]/.test(body))) {
        const end = match.index! + match[0]!.lastIndexOf(label);
        const nearby = file.text.slice(Math.max(0, end - 2048), end);
        literal =
          /caption:\s*\[([^\[\]]+)\]\s*,?\s*\)\s*$/u.exec(nearby)?.[1] ??
          /\[([^\[\]]+)\]\s*$/u.exec(nearby)?.[1] ??
          "";
      }
      if (found.size >= MAX_ANCHORS) return { found, limited: true };
      found.set(
        key,
        found.has(key) || literal.includes("#")
          ? ""
          : literal.replace(/\s+/gu, ""),
      );
    }
  }
  return { found, limited: false };
}

function uniquePage(proof: Proof, text?: string) {
  if (!text || text.length < 3) return;
  const pos = proof.text.indexOf(text);
  if (pos < 0 || proof.text.indexOf(text, pos + 1) >= 0) return;
  const start = proof.ends.findIndex((end) => end > pos);
  const end = proof.ends.findIndex((end) => end >= pos + text.length);
  const page = proof.runs[start]?.page;
  if (page !== undefined && proof.runs[end]?.page === page) return page + 1;
}

function overflow({ result }: Snapshot) {
  return result.diagnostics
    .filter((d) => /overflow|overfull|does not fit|too large/i.test(d.message))
    .map((d) => [d.path, d.message].filter(Boolean).join(" — "));
}

export function compareLayoutAnchors(
  before: ProjectInput,
  after: ProjectInput,
  current: Snapshot,
  proposed: Snapshot,
) {
  const a = anchors(before),
    b = anchors(after);
  const moved: { key: string; from: number; to: number }[] = [];
  const unresolved: string[] = [];
  for (const key of new Set([...a.found.keys(), ...b.found.keys()])) {
    const from = uniquePage(current.proof, a.found.get(key));
    const to = uniquePage(proposed.proof, b.found.get(key));
    if (from === undefined || to === undefined) unresolved.push(key);
    else if (from !== to) moved.push({ key, from, to });
  }
  const previous = new Set(overflow(current));
  const extraPages =
    (proposed.result.pageCount ?? proposed.result.pages.length) -
    (current.result.pageCount ?? current.result.pages.length);
  return {
    moved,
    unresolved,
    extraPages,
    limited: a.limited || b.limited,
    overflow: overflow(proposed).filter((message) => !previous.has(message)),
  };
}
