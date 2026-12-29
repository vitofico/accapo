/**
 * LaTeX → Typst common-subset structural converter (roadmap #15.2) — PURE,
 * offline, framework-free.
 *
 * HARD SCOPE CAP (Architect ruling): this is NOT a general LaTeX parser. There is
 * no macro expansion, no math-engine ambition, no `\usepackage`-aware behavior.
 * It deterministically converts the COMMON DOCUMENT SUBSET (title block, headings,
 * basic inline markup, nested itemize/enumerate, prose environments, code blocks,
 * image floats, inline + display math, line breaks, comments)
 * and HONESTLY REPORTS everything else as an `UnconvertedItem` while passing the
 * raw text through so nothing is silently lost. It is a wedge for the agent loop,
 * which repairs the long tail later — lossy, but honest.
 *
 * Implementation is a hand-rolled line/segment scanner (the offline-parser idiom
 * from `citation.ts`); no DOM, no network, no dependencies.
 *
 * Math content is retained by default. The workspace opts into a small
 * reviewed subset (standalone fractions and square roots with atomic
 * operands) and reports remaining commands against their original lines.
 */

import { foldLatexAccents } from "./citation.js";

/** One thing the converter could not faithfully translate (honest reporting). */
export interface UnconvertedItem {
  /** A coarse category, e.g. "unknown-command", "environment", "preamble". */
  kind: string;
  /** 1-based source line where the item was encountered. */
  line: number;
  /** The raw source snippet that was not converted. */
  snippet: string;
}

/** The result of a conversion: the Typst text plus the honest unconverted list. */
export interface LatexConvertResult {
  typst: string;
  unconverted: UnconvertedItem[];
}

/**
 * Convert a LaTeX document (or fragment) to Typst over the common subset.
 * Deterministic and pure: same input always yields the same output.
 */
export interface LatexReview {
  math?: boolean;
  image?: (name:string)=>string;
  label?: (name:string)=>void;
  reference?: (name:"cite"|"ref",key:string,line:number)=>string;
}
interface ConversionLog {
  options:LatexReview;
  push:(item:UnconvertedItem)=>void;
}

/** One source line, or a piece of it that a block marker was split from. */
interface Line {
  text: string;
  /** `text` without its TeX comment. Empty for the literal body of a code block. */
  code: string;
  /** 1-based line in the original source. */
  lineNo: number;
}
/** Original source line of an offset into a run of joined lines. */
type LineAt = (offset: number) => number;

/** The split document, shared by every nested environment. */
interface Source {
  lines: Line[];
  envMarkers: EnvMarkerIndex;
  log: ConversionLog;
  /** Rendered title block, written where `\maketitle` stands. */
  title: string | null;
}

/** Join the code of consecutive lines, keeping the way back to each line. */
function joinCode(lines: readonly Line[]): { text: string; lineAt: LineAt } {
  const starts: number[] = [];
  let length = 0;
  for (const line of lines) {
    starts.push(length);
    length += line.code.length + 1;
  }
  return {
    text: lines.map((line) => line.code).join("\n"),
    lineAt: (offset) => {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle]! <= offset) low = middle;
        else high = middle - 1;
      }
      return lines[low]?.lineNo ?? 1;
    },
  };
}

// Convert only a complete formula with atomic operands. Leave surrounding TeX
// notation unchanged when translating a piece would imply stronger fidelity.
function reviewedMath(text: string, lineAt: LineAt, log: ConversionLog) {
  if (!log.options.math) return text;
  const fraction = /^\\frac\{([a-zA-Z]|\d+)\}\{([a-zA-Z]|\d+)\}$/.exec(
    text.trim(),
  );
  if (fraction) return "frac(" + fraction[1] + ", " + fraction[2] + ")";
  const root = /^\\sqrt\{([a-zA-Z]|\d+)\}$/.exec(text.trim());
  if (root) return "sqrt(" + root[1] + ")";
  let offset = 0;
  for (const snippet of text.split("\n")) {
    if (/\\[a-zA-Z]/.test(snippet.replace(/\\label\{[\w.:-]+\}/g, "")))
      log.push({ kind: "untranslated-math", line: lineAt(offset), snippet });
    offset += snippet.length + 1;
  }
  return text;
}

export function latexToTypst(tex: string,options:LatexReview={}): LatexConvertResult {
  const items: UnconvertedItem[] = [];
  const log: ConversionLog = { options, push: (item) => items.push(item) };
  if (tex.length === 0) {
    return { typst: "", unconverted:items };
  }

  // Every piece keeps its ORIGINAL 1-based line number so the unconverted
  // catalog stays honest after the preamble is stripped and lines are split.
  const { lines, title } = stripPreambleAndDocument(
    splitBlockMarkers(tex),
    log,
  );

  // #22.2 SEC-22.2-7: per-conversion cache of environment begin/end marker line
  // indices, keyed by env name, so finding an end walks only the relevant marker
  // lines instead of rescanning to EOF for every opener. This bounds the total
  // env-matching work to O(n) regardless of how many UNMATCHED `\begin{env}` a
  // hostile input piles up (was O(k·n)). Nested environments convert a range of
  // the same lines, so they share the index.
  const envMarkers = new EnvMarkerIndex(
    lines.map(({ code, lineNo }) => ({ text: code, lineNo })),
  );
  const out = convertBlocks(
    { lines, envMarkers, log, title },
    0,
    lines.length,
    0,
  );
  return { typst: out.join("\n"), unconverted: items };
}

// ---------------------------------------------------------------------------
// Block markers
// ---------------------------------------------------------------------------

const LIST_MARKERS: Readonly<Record<string, string>> = {
  itemize: "-",
  enumerate: "+",
};
const EQUATION_ENVS = new Set(["equation", "equation*", "displaymath"]);
const FLOAT_ENVS = new Set(["figure", "figure*", "table", "table*"]);
/** Bodies kept literally as a Typst raw block. */
const RAW_ENVS = new Set(["verbatim", "lstlisting", "minted"]);
/** Bodies that hold no TeX to interpret. */
const LITERAL_ENVS = new Set([...RAW_ENVS, "verbatim*", "comment"]);
/** Environments of ordinary prose, with the Typst that opens and closes each. */
const PROSE_ENVS: Readonly<Record<string, readonly [string, string]>> = {
  abstract: ["#heading(numbering: none, outlined: false)[Abstract]\n", ""],
  quote: ["#quote(block: true)[", "]"],
  quotation: ["#quote(block: true)[", "]"],
  center: ["#align(center)[", "]"],
  flushleft: ["#align(left)[", "]"],
  flushright: ["#align(right)[", "]"],
};
const SPLIT_ENVS = new Set([
  "document",
  ...Object.keys(LIST_MARKERS),
  ...Object.keys(PROSE_ENVS),
  ...EQUATION_ENVS,
  ...FLOAT_ENVS,
  ...LITERAL_ENVS,
]);

const OPTIONS = String.raw`\[(?:[^\[\]{}]|\{[^{}]*\})*\]`;
const OPTIONS_RE = new RegExp(String.raw`\s*${OPTIONS}`, "y");
const MINTED_ARGS_RE = new RegExp(
  String.raw`(?:\s*${OPTIONS})?\s*\{[^{}]*\}`,
  "y",
);
const TAKES_OPTIONS = new Set([
  ...Object.keys(LIST_MARKERS),
  ...FLOAT_ENVS,
  "lstlisting",
]);

/** Index just past the arguments that belong to `\begin{env}`. */
function markerEnd(line: string, env: string, at: number): number {
  const args =
    env === "minted"
      ? MINTED_ARGS_RE
      : TAKES_OPTIONS.has(env)
        ? OPTIONS_RE
        : null;
  if (!args) return at;
  args.lastIndex = at;
  return args.test(line) ? args.lastIndex : at;
}

/**
 * Split the source into lines, giving each marker of a known block a line of its
 * own, so text before or after it on the same source line is converted like any
 * other text. One pass: comments, `\verb`, literal bodies and brace groups that
 * close on their line (a macro definition, for example) are stepped over.
 */
function splitBlockMarkers(tex: string): Line[] {
  const out: Line[] = [];
  let literal = "";
  let literalFrom = 0;
  let lists = 0;
  for (const [index, line] of tex.split(/\r?\n/).entries()) {
    const lineNo = index + 1;
    const groups = line.includes("{") ? bracePairs(line) : null;
    const marker =
      /\\(?:(begin|end)\{([^{}]*)\}|(item|maketitle)(?![a-zA-Z])|verb\*?([^\w\s*]))/y;
    let from = 0;
    let i = 0;
    let codeEnd = line.length;
    const flush = (to: number): void => {
      const text = line.slice(from, to);
      if (text.trim()) out.push({ text, code: literal ? "" : text, lineNo });
      from = to;
    };
    while (i < line.length) {
      if (literal) {
        const close = "\\end{" + literal + "}";
        const at = line.indexOf(close, i);
        if (at < 0) break;
        flush(at);
        i = at + close.length;
        out.push({ text: close, code: close, lineNo });
        while (line[i] === " " || line[i] === "\t") i++;
        from = i;
        literal = "";
        continue;
      }
      const ch = line[i];
      if (ch === "%") {
        codeEnd = i;
        break;
      }
      if (ch === "{" && groups![i]! > i) {
        i = groups![i]!;
        continue;
      }
      if (ch !== "\\") {
        i++;
        continue;
      }
      marker.lastIndex = i;
      const found = marker.exec(line);
      if (!found) {
        i += 2;
        continue;
      }
      const [, edge, env, command, verb] = found;
      const end = marker.lastIndex;
      if (verb !== undefined) {
        const close = line.indexOf(verb, end);
        i = close < 0 ? line.length : close + 1;
      } else if (command === "item") {
        if (lists > 0) flush(i);
        i = end;
      } else if (command === "maketitle" || SPLIT_ENVS.has(env!)) {
        flush(i);
        from = i;
        i = edge === "begin" ? markerEnd(line, env!, end) : end;
        const text = line.slice(from, i);
        out.push({ text, code: text, lineNo });
        if (edge === "begin" && LITERAL_ENVS.has(env!)) {
          literal = env!;
          literalFrom = out.length;
        } else {
          while (line[i] === " " || line[i] === "\t") i++;
        }
        from = i;
        if (env! in LIST_MARKERS)
          lists = Math.max(0, lists + (edge === "begin" ? 1 : -1));
      } else {
        i = end;
      }
    }
    const text = line.slice(from);
    const code = literal ? "" : line.slice(from, codeEnd);
    // Nothing is left of a line that ended with a marker, or with its comment.
    if (from === 0 || (literal ? text : code).trim())
      out.push({ text, code, lineNo });
  }
  // Without its end marker the rest is no literal body: convert it as text.
  if (literal) for (const line of out.slice(literalFrom)) line.code = line.text;
  return out;
}

// ---------------------------------------------------------------------------
// Preamble / document body isolation
// ---------------------------------------------------------------------------

/**
 * If a `\begin{document}` is present, keep only the text up to `\end{document}`,
 * recording the document class as a note. The title, author and date are carried
 * into the block that `\maketitle` prints, or noted when nothing prints them. If
 * there is no `\begin{document}`, treat the whole input as a body fragment.
 */
function stripPreambleAndDocument(
  lines: Line[],
  log: ConversionLog,
): { lines: Line[]; title: string | null } {
  const begin = lines.findIndex((line) => line.code === "\\begin{document}");
  if (begin === -1) return { lines, title: null };
  const stop = lines.findIndex(
    (line, i) => i > begin && line.code === "\\end{document}",
  );
  const body = lines.slice(begin + 1, stop < 0 ? undefined : stop);

  const preamble = joinCode(lines.slice(0, begin));
  const documentClass = /\\documentclass(?:\[[^\]]*\])?\{([^}]*)\}/.exec(
    preamble.text,
  );
  if (documentClass) {
    log.push({
      kind: "preamble",
      line: preamble.lineAt(documentClass.index),
      snippet: `documentclass: ${documentClass[1]}`,
    });
  }

  const prints = body.some((line) => line.code === "\\maketitle");
  const parts: Record<string, string> = {};
  for (const name of ["title", "author", "date"]) {
    const command = readCommand(preamble.text, name);
    const value = command?.arg.replace(/\s+/g, " ").trim();
    if (!command || !value) continue;
    const line = preamble.lineAt(command.at);
    // The build date is not text the author wrote.
    if (!prints || (name === "date" && value.includes("\\today"))) {
      log.push({ kind: "preamble", line, snippet: `${name}: ${value}` });
    } else if (name === "author") {
      const people = value
        .split(/\s*\\(?:and|And|AND)(?![a-zA-Z])\s*/)
        .filter(Boolean);
      const shown = people.map((person) =>
        convertInContent(person, line, log),
      );
      parts.author = shown.join(
        shown.some((person) => person.includes("\\ ")) ? "\n\n  " : ", ",
      );
      const names = people.map(plainName).filter(Boolean);
      // A single name needs the comma to be read as an array.
      const list = names.map((n) => `"${escapeTypstString(n)}"`).join(", ");
      if (list) parts.names = `(${list}${names.length === 1 ? "," : ""})`;
    } else {
      parts[name] = convertInContent(value, line, log);
    }
  }
  if (!parts.title && !parts.author) return { lines: body, title: null };
  const metadata = [
    ...(parts.title ? [`title: [${parts.title}]`] : []),
    ...(parts.names ? [`author: ${parts.names}`] : []),
  ];
  const shown = [
    ...(parts.title
      ? [`  #text(size: 1.5em, weight: "bold")[${parts.title}]`]
      : []),
    ...(parts.author ? [`  ${parts.author}`] : []),
    ...(parts.date ? [`  ${parts.date}`] : []),
  ];
  const title =
    (metadata.length ? `#set document(${metadata.join(", ")})\n` : "") +
    `#align(center)[\n${shown.join("\n\n")}\n]`;
  return { lines: body, title };
}

/** Find `\name[…]{arg}`; `arg` may span lines. */
function readCommand(
  text: string,
  name: string,
): { arg: string; at: number } | null {
  const found = new RegExp(
    String.raw`\\${name}(?![a-zA-Z])\*?\s*(?:\[[^\]]*\]\s*)?\{`,
  ).exec(text);
  const body =
    found && readBraceBalanced(text, found.index + found[0].length - 1);
  return body ? { arg: body.inner, at: found.index } : null;
}

/** The name alone, for the file's metadata; empty when TeX remains in it. */
function plainName(person: string): string {
  const name = foldLatexAccents(
    person.split("\\\\")[0]!.replace(/\\thanks\s*\{[^{}]*\}/g, ""),
  )
    .replace(/[{}]/g, "")
    .replace(/~/g, " ")
    .trim();
  return /[\\$]/.test(name) ? "" : name;
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

/** LaTeX itself stops at about six levels. The cap bounds hostile nesting. */
const MAX_ENV_DEPTH = 20;

const HEADING_RE =
  /^\\(section|subsection|subsubsection)\*?\{([\s\S]*?)\}\s*(?:\\label\{([\w.:-]+)\})?\s*$/;

function startsBlock(code: string): boolean {
  return /^\\(?:begin\{|\[|maketitle$)/.test(code) || HEADING_RE.test(code);
}

/** Convert the lines `[from, to)`: environments, display math, headings, paragraphs. */
function convertBlocks(
  source: Source,
  from: number,
  to: number,
  depth: number,
): string[] {
  const { lines, log } = source;
  const out: string[] = [];
  let i = from;
  while (i < to) {
    const { code, lineNo } = lines[i]!;
    const trimmed = code.trim();
    if (!trimmed) {
      out.push("");
      i++;
      continue;
    }

    // Environment openers consume through their matching \end{...}.
    const env = /^\\begin\{([^}]*)\}/.exec(trimmed)?.[1];
    if (env !== undefined) {
      i = convertEnvironment(source, env, i, to, out, depth);
      continue;
    }

    // Display math opener \[ ... \] (possibly spanning lines).
    if (trimmed.startsWith("\\[")) {
      i = convertDisplayMath(source, i, to, out);
      continue;
    }

    if (trimmed === "\\maketitle" && source.title !== null) {
      out.push(source.title);
      source.title = null;
      i++;
      continue;
    }

    const heading = HEADING_RE.exec(trimmed);
    if (heading) {
      const prefix =
        heading[1] === "section"
          ? "="
          : heading[1] === "subsection"
            ? "=="
            : "===";
      const label = heading[3];
      if (label) log.options.label?.(label);
      out.push(
        `${prefix} ${convertInline(heading[2] ?? "", () => lineNo, log)}` +
          (label ? ` <${label}>` : ""),
      );
      i++;
      continue;
    }

    // A paragraph is converted whole, because authors wrap their source and math
    // or emphasis can cross a line break. A line that is only a comment does not
    // end it.
    const paragraph: Line[] = [];
    for (; i < to; i++) {
      const line = lines[i]!;
      const next = line.code.trim();
      if (!next && !line.text.trim()) break;
      if (paragraph.length > 0 && startsBlock(next)) break;
      if (next) paragraph.push(line);
    }
    const { text, lineAt } = joinCode(paragraph);
    out.push(convertInline(text, lineAt, log));
  }
  return out;
}

/**
 * Convert (or report) the environment that opens at `start`. Returns the index of
 * the next line to convert. Appends rendered Typst to `out`.
 */
function convertEnvironment(
  source: Source,
  env: string,
  start: number,
  to: number,
  out: string[],
  depth: number,
): number {
  const { lines, log } = source;
  const found = source.envMarkers.endFor(env, start);
  const end = found < to ? found : start;

  // A known environment always closes on a later line, see splitBlockMarkers.
  if (end > start && depth < MAX_ENV_DEPTH) {
    const inner = lines.slice(start + 1, end);
    const prose = Object.hasOwn(PROSE_ENVS, env) ? PROSE_ENVS[env] : undefined;
    let rendered: string | null = null;
    if (Object.hasOwn(LIST_MARKERS, env)) {
      rendered = renderListEnv(
        source,
        LIST_MARKERS[env]!,
        start + 1,
        end,
        depth,
      );
    } else if (prose) {
      const body = trimBlankLines(
        convertBlocks(source, start + 1, end, depth + 1).join("\n"),
      );
      rendered = [prose[0], body, prose[1]].filter(Boolean).join("\n");
    } else if (EQUATION_ENVS.has(env)) {
      const body = joinCode(inner);
      rendered = emitDisplayMath(
        reviewedMath(body.text, body.lineAt, log).trim(),
      );
    } else if (RAW_ENVS.has(env)) {
      // The body is LITERAL: no inline conversion, no math escaping. NOT unconverted.
      rendered = renderRawBlock(
        inner.map((l) => l.text).join("\n"),
        codeLanguage(env, lines[start]!.text),
      );
    } else if (FLOAT_ENVS.has(env)) {
      // Only when there is an `\includegraphics` to anchor the figure body; a
      // float WITHOUT a graphic (e.g. a tabular-only table) has no faithful body,
      // so it falls through to the comment fallback below (still reported).
      rendered = renderFloat(inner, env.endsWith("*"), log);
    }
    if (rendered !== null) {
      if (rendered) out.push(rendered);
      return end + 1;
    }
  }

  // Everything else (tabular, align, no-graphic floats, custom envs, …) is
  // unconverted but kept verbatim as a Typst comment so the raw content is
  // never silently lost. Text after the closing marker is converted as usual.
  const block = lines.slice(start, end + 1);
  const last = block[block.length - 1]!;
  const closed = last.code.lastIndexOf("\\end{");
  const split = closed < 0 ? 0 : last.code.indexOf("}", closed) + 1;
  const tail = split ? last.code.slice(split).trim() : "";
  // A brace alone only closes a group around the environment.
  const resume = /[^}]/.test(tail);
  if (resume)
    block[block.length - 1] = { ...last, text: last.text.slice(0, split) };
  log.push({
    kind: "environment",
    line: lines[start]!.lineNo,
    snippet: block.map((l) => l.text).join("\n"),
  });
  for (const l of block) out.push(`// ${l.text}`);
  if (!resume) return end + 1;
  lines[end] = { ...last, text: tail, code: tail };
  return end;
}

/** Drop blank lines at both ends, keeping the indentation of the first line. */
function trimBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
}

/**
 * A per-conversion index of environment begin/end marker lines, grouped by env
 * name. This is the SEC-22.2-7 fix.
 *
 * The whole document is scanned ONCE (`buildMarkers`, on first lookup) with a
 * global `/\\begin\{([^}]*)\}/g` + `/\\end\{([^}]*)\}/g` extraction, appending
 * each marker line to its captured name's begin/end list. Per-name pairing is
 * then computed from just that name's (small) marker lists via a stack pass.
 * So total cost is **O(n + total markers)** regardless of how many DISTINCT env
 * names appear — k unmatched openers of k DISTINCT names no longer trigger k
 * full-document rescans (the earlier per-name lazy build did, reintroducing the
 * O(k·n) DoS this fix exists to kill).
 *
 * EXACT equivalence with the original `findEnvEnd` forward scan is preserved:
 *  - For a given name a line counts as ONE begin if it contains `\begin{NAME}`
 *    and ONE end if it contains `\end{NAME}` (per-line boolean — multiple
 *    occurrences of the same name on one line collapse to one, matching the
 *    original `.test()`); the depth step within a line is +1 then -1
 *    (begin-before-end). A line with both a begin and an end for the same name
 *    is push-then-pop → it pairs with itself, exactly like today.
 *  - Names are captured with `[^}]*`, the same recognizer the main dispatch
 *    loop uses — the recognized-env set is unchanged.
 *  - An unmatched opener resolves to itself (the original returns `start`).
 */
export class EnvMarkerIndex {
  private readonly lines: Array<{ text: string; lineNo: number }>;
  // Per env name → ascending line indices of its begin / end markers (one entry
  // per line, deduped, matching the per-line boolean of the original `.test()`).
  private markers: Map<string, { begins: number[]; ends: number[] }> | null = null;
  // Per env name → memoized `begin line → resolved end line` pairing table.
  private readonly pairings = new Map<string, Map<number, number>>();

  constructor(lines: Array<{ text: string; lineNo: number }>) {
    this.lines = lines;
  }

  /**
   * Resolve the matching `\end{env}` line for the `\begin{env}` opener at
   * `start` — O(1) after the one-time global marker scan + a per-name pairing
   * pass over only that name's markers. Falls back to `start` when unmatched.
   */
  endFor(env: string, start: number): number {
    let table = this.pairings.get(env);
    if (!table) {
      table = this.buildPairings(env);
      this.pairings.set(env, table);
    }
    return table.get(start) ?? start;
  }

  /** One global pass: group every begin/end marker line by its captured name. */
  private buildMarkers(): Map<string, { begins: number[]; ends: number[] }> {
    const markers = new Map<string, { begins: number[]; ends: number[] }>();
    const slot = (name: string): { begins: number[]; ends: number[] } => {
      let s = markers.get(name);
      if (!s) {
        s = { begins: [], ends: [] };
        markers.set(name, s);
      }
      return s;
    };
    const beginRe = /\\begin\{([^}]*)\}/g;
    const endRe = /\\end\{([^}]*)\}/g;
    for (let i = 0; i < this.lines.length; i++) {
      const t = this.lines[i]!.text;
      // Per-line, per-name boolean (a name appearing twice on a line is ONE
      // begin / ONE end, matching the original `.test()`); dedupe via a Set.
      let seenBegin: Set<string> | null = null;
      let seenEnd: Set<string> | null = null;
      let m: RegExpExecArray | null;
      beginRe.lastIndex = 0;
      while ((m = beginRe.exec(t)) !== null) {
        const name = m[1]!;
        if (!seenBegin) seenBegin = new Set();
        if (seenBegin.has(name)) continue;
        seenBegin.add(name);
        slot(name).begins.push(i);
      }
      endRe.lastIndex = 0;
      while ((m = endRe.exec(t)) !== null) {
        const name = m[1]!;
        if (!seenEnd) seenEnd = new Set();
        if (seenEnd.has(name)) continue;
        seenEnd.add(name);
        slot(name).ends.push(i);
      }
    }
    return markers;
  }

  private buildPairings(env: string): Map<number, number> {
    if (!this.markers) this.markers = this.buildMarkers();
    const table = new Map<number, number>();
    const m = this.markers.get(env);
    if (!m) return table; // no markers for this name → every opener unmatched
    // Merge this name's begin/end marker lines in ascending order, applying
    // begin-before-end within a line, and pair via a stack — identical to the
    // original forward scan, but over only this name's markers.
    const stack: number[] = [];
    let bi = 0;
    let ei = 0;
    while (bi < m.begins.length || ei < m.ends.length) {
      const bLine = bi < m.begins.length ? m.begins[bi]! : Infinity;
      const eLine = ei < m.ends.length ? m.ends[ei]! : Infinity;
      // On a line carrying both, process the begin first (push), then the end
      // (pop) — net self-contained, so the opener pairs with its own line.
      if (bLine <= eLine) {
        stack.push(bLine);
        bi++;
      } else {
        const open = stack.pop();
        if (open !== undefined) table.set(open, eLine);
        ei++;
      }
    }
    // Unmatched openers resolve to themselves (the original returns `start`).
    for (const open of stack) table.set(open, open);
    return table;
  }
}

/** Render the list body `[from, to)`: each `\item`, with whatever it holds, under `marker`. */
function renderListEnv(
  source: Source,
  marker: string,
  from: number,
  to: number,
  depth: number,
): string {
  const { lines } = source;
  const items: number[] = [];
  for (let i = from; i < to; i++) {
    const code = lines[i]!.code.trim();
    const env = /^\\begin\{([^}]*)\}/.exec(code)?.[1];
    // An \item of a nested environment is not one of ours.
    if (env !== undefined) {
      const end = source.envMarkers.endFor(env, i);
      if (end < to) i = end;
    } else if (/^\\item(?![a-zA-Z])/.test(code)) {
      items.push(i);
    }
  }
  const convert = (start: number, end: number): string =>
    trimBlankLines(convertBlocks(source, start, end, depth + 1).join("\n"))
      .trimStart()
      .replace(/\n(?=.)/g, "\n  ");

  const out: string[] = [];
  const lead = convert(from, items[0] ?? to);
  if (lead) out.push(`  ${lead}`);
  for (const [n, start] of items.entries()) {
    const line = lines[start]!;
    const rest = line.code.replace(/^\s*\\item\s*/, "");
    lines[start] = { ...line, text: rest, code: rest };
    const end = items[n + 1] ?? to;
    const first = lines.slice(start, end).find((l) => l.code.trim());
    const body = convert(start, end);
    // A block needs its own line: "- + x" is one item whose text is "+ x".
    out.push(
      `${marker}${first?.code.trim().startsWith("\\begin{") ? "\n  " : " "}${body}`.trimEnd(),
    );
  }
  return out.join("\n");
}

/** The fence language of `\begin{lstlisting}[language=X]` or `\begin{minted}{X}`. */
function codeLanguage(env: string, opener: string): string {
  const name =
    env === "minted"
      ? /\{([^{}]*)\}\s*$/.exec(opener)?.[1]
      : /[[,]\s*language\s*=\s*\{?([^,\]{}]*)/.exec(opener)?.[1];
  const language = name?.trim().toLowerCase() ?? "";
  return /^[a-z0-9+-]+$/.test(language) ? language : "";
}

/**
 * Render a verbatim/lstlisting body as a Typst raw block (G3). The body is kept
 * LITERAL — no inline conversion, no math escaping. To stop the body breaking
 * out of the fence, we choose a backtick fence STRICTLY LONGER than the longest
 * run of backticks anywhere in the body (the standard raw-block escape), so no
 * line inside can ever match (or exceed) the surrounding fence.
 */
function renderRawBlock(body: string, language: string): string {
  let longest = 0;
  let run = 0;
  for (const ch of body) {
    if (ch === "`") {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${body}\n${fence}`;
}

/**
 * Render an inline code span (`\texttt`) as a Typst inline raw. A backtick inside
 * the body would prematurely close a single-backtick span, so — mirroring
 * `renderRawBlock` — we pick a fence STRICTLY LONGER than the longest backtick run
 * in the body. When the body itself starts or ends with a backtick we pad a single
 * space so the fence and the body stay visually separate. The common case (no
 * backtick) keeps the plain single-backtick form.
 */
function renderInlineCode(body: string): string {
  let longest = 0;
  let run = 0;
  for (const ch of body) {
    if (ch === "`") {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  if (longest === 0) return `\`${body}\``;
  const fence = "`".repeat(longest + 1);
  const lead = body.startsWith("`") ? " " : "";
  const trail = body.endsWith("`") ? " " : "";
  return `${fence}${lead}${body}${trail}${fence}`;
}

const GRAPHICS_RE = /\\includegraphics\s*(?:\[([^\]]*)\])?\s*\{([^{}\n]+)\}/g;

/**
 * Render an image call, keeping the width the author chose. `path` is escaped for
 * the string literal. `lost` receives each option that has no counterpart here.
 */
export function imageCall(
  path: string,
  options: string,
  lost: (option: string) => void,
): string {
  let width = "";
  for (const raw of options.split(/,(?![^{}]*\})/)) {
    const option = raw.replace(/\s+/g, " ").trim();
    if (!option) continue;
    const size =
      /^width ?= ?(\d+\.?\d*|\.\d+)? ?(?:\\(?:textwidth|linewidth|columnwidth)|(cm|mm|in|pt))$/.exec(
        option,
      );
    if (size && (size[1] || !size[2])) {
      const amount = Number(size[1] ?? 1);
      width = size[2]
        ? `${amount}${size[2]}`
        : `${Number((amount * 100).toFixed(2))}%`;
    } else {
      lost(option);
    }
  }
  return `image("${escapeTypstString(path)}"${width ? `, width: ${width}` : ""})`;
}

/**
 * Render a figure/table float as a Typst `#figure(...)` (G3). The body is each
 * `\includegraphics{path}` mapped to `image("path")`; the `\caption{...}` becomes
 * `caption: [<inline-converted text>]`; a `\label{...}` becomes a trailing Typst
 * `<label>`. A starred float spans both columns. Returns `null` when there is no
 * `\includegraphics` to anchor the figure — the caller then falls back to the
 * honest comment behavior rather than emitting an empty figure.
 *
 * No document rescan is introduced: this walks ONLY the float's own already-
 * sliced `inner` lines (a per-environment local scan, not a whole-document one),
 * so the O(n) env-matching guarantee from SEC-22.2-7 is untouched.
 */
function renderFloat(
  inner: Line[],
  spansColumns: boolean,
  log: ConversionLog,
): string | null {
  const { text: source, lineAt } = joinCode(inner);
  if (
    /\\(?:begin\{|subfigure|subfloat)/.test(source) ||
    (source.match(/\\caption\b/g)?.length ?? 0) > 1
  )
    return null;
  const images = [...source.matchAll(GRAPHICS_RE)];
  if (
    !images.length ||
    images.length !== (source.match(/\\includegraphics/g)?.length ?? 0)
  )
    return null;
  const caption = readCommand(source, "caption");
  if (!caption && source.includes("\\caption")) return null;
  const label = /\\label\{([^}]*)\}/.exec(source)?.[1];

  const literals = images.map((found) => {
    const lost = (option: string): void =>
      log.push({
        kind: "image-option",
        line: lineAt(found.index),
        snippet: `\\includegraphics[${option}]`,
      });
    const path = log.options.image?.(found[2]!) ?? found[2]!;
    const options = found[1] ?? "";
    // In a grid a relative width would be measured against the cell, not the page.
    const relative =
      images.length > 1 &&
      /width\s*=[^,]*\\(?:text|line|column)width/.exec(options)?.[0];
    if (relative) lost(relative);
    return imageCall(
      path,
      relative ? options.replace(relative, "") : options,
      lost,
    );
  });
  const body =
    literals.length === 1
      ? literals[0]
      : `grid(columns: ${literals.length}, ${literals.join(", ")})`;
  const parts: string[] = [`  ${body},`];
  if (caption) {
    // The caption may contain inline LaTeX — convert it with the same inline
    // pass the body text uses, which escapes everything that could close the
    // content block it is interpolated in. Its line breaks are only wrapping.
    const text = caption.arg.trim().replace(/\s*\n\s*/g, " ");
    parts.push(
      `  caption: [${convertInContent(text, lineAt(caption.at), log)}],`,
    );
  }
  if (spansColumns) parts.push(`  scope: "parent",`, `  placement: auto,`);
  // Emit the Typst label only when it is composed of label-safe characters
  // (letters, digits, and `_-.:`), matching the LaTeX keys real documents use.
  // A label carrying anything else (e.g. a `>` that would close the label, or
  // whitespace) is DROPPED rather than risk injecting active Typst — labels are
  // a best-effort convenience, not load-bearing for content fidelity.
  const safeLabel =
    label !== undefined && LABEL_SAFE_RE.test(label) ? label : "";
  if (safeLabel && caption) log.options.label?.(safeLabel);
  return `#figure(\n${parts.join("\n")}\n)${safeLabel && ` <${safeLabel}>`}`;
}

// ---------------------------------------------------------------------------
// Display math (\[ ... \])
// ---------------------------------------------------------------------------

/**
 * Convert a `\[ ... \]` display block starting at `start`. The closing `\]` may be
 * on the same line or a later one. Returns the index of the next line to convert.
 */
function convertDisplayMath(
  source: Source,
  start: number,
  to: number,
  out: string[],
): number {
  const { lines, log } = source;
  let end = start;
  while (end < to - 1 && !lines[end]!.code.includes("\\]")) end++;
  const { text, lineAt } = joinCode(lines.slice(start, end + 1));
  // Strip the \[ … \] delimiters; keep the inner math, neutralized so a raw
  // `$`/`#` in the body cannot terminate the Typst block / go active. G6 lifts a
  // single `\label{key}` out of the body into a Typst post-block label.
  const open = text.indexOf("\\[") + 2;
  const stop = text.indexOf("\\]");
  const body = text.slice(open, stop < 0 ? undefined : stop);
  const lead = body.length - body.trimStart().length;
  out.push(
    emitDisplayMath(
      reviewedMath(body.trim(), (offset) => lineAt(open + lead + offset), log),
    ),
  );
  const tail = stop < 0 ? "" : text.slice(stop + 2).trim();
  if (!tail) return end + 1;
  lines[end] = { ...lines[end]!, text: tail, code: tail };
  return end;
}

// A LaTeX label key is conventionally letters/digits + `_-.:` (e.g. `eq:gap`);
// match exactly the safe charset the figure path already allows so an emitted
// Typst label can never carry a `>` (which would close the label) or whitespace.
const LABEL_SAFE_RE = /^[A-Za-z0-9_\-.:]+$/;
// One `\label{…}` occurrence; the body is `[^{}]*` so it cannot span nested
// braces (real labels never do) and the single match keeps this a LINEAR scan.
const MATH_LABEL_RE = /\\label\{([^{}]*)\}/;

/**
 * Emit a Typst display-math block for `body`, lifting a single `\label{key}` out
 * of the math (G6). The label is stripped from the math body and, when its key
 * is label-safe, appended as a Typst post-block label (`$ … $ <key>`). When
 * there is no `\label` the output is byte-identical to `$ ${escape(body)} $`.
 * The remaining body is always passed through `escapeTypstMathBody`.
 */
function emitDisplayMath(body: string): string {
  const m = body.match(MATH_LABEL_RE);
  if (m === null) return `$ ${escapeTypstMathBody(body)} $`;
  const key = m[1]!;
  // Remove the FIRST `\label{…}` and tidy the whitespace it leaves behind so the
  // math body reads cleanly (a `\label` on its own source line is common).
  const stripped = body.replace(MATH_LABEL_RE, "").replace(/\s+/g, " ").trim();
  const block = `$ ${escapeTypstMathBody(stripped)} $`;
  // Drop (do not inject) a label whose key carries anything outside the safe
  // charset — labels are a best-effort convenience, not load-bearing content.
  return LABEL_SAFE_RE.test(key) ? `${block} <${key}>` : block;
}

// ---------------------------------------------------------------------------
// Inline conversion (segment scanner)
// ---------------------------------------------------------------------------

/** Typst-special characters escaped inside PLAIN text runs (not inside math). */
const TYPST_SPECIAL = new Set([
  "#",
  "*",
  "_",
  "@",
  "<",
  "`",
  ">",
  "$",
  "[",
  "]",
]);

/**
 * Maximum inline-markup recursion depth (#22.2 hardening). `renderCommand`
 * recurses into `convertInline` for each nested wrapping command (\textbf{…},
 * \emph{…}, …), so a hostile `\textbf{\textbf{…{x}…}}` nest scales recursion with
 * nesting depth and overflows the call stack (~5000 frames) — an unhandled
 * `RangeError` that crashes the otherwise-throwless import. No real document
 * nests inline markup anywhere near this; at the cap we stop recursing and keep
 * the body as escaped literal text (content preserved), recording the truncation
 * so the loss stays honest. The bound is far above any legitimate nesting and far
 * below the stack limit.
 */
const MAX_INLINE_DEPTH = 200;

/** Convert text that stands inside `[…]`: its end must not escape the bracket. */
function convertInContent(
  text: string,
  line: number,
  log: ConversionLog,
): string {
  return convertInline(text, () => line, log, 1);
}

/**
 * Convert an inline run. Walks the string segment by segment:
 *   - `% …`        → a LaTeX comment; the rest of the line is dropped.
 *   - `$ … $`      → inline math, PASSED THROUGH verbatim (delimiters kept).
 *   - `\\`         → a Typst line break (literal backslash).
 *   - `\cmd{…}`    → a known markup command, or an honestly-reported unknown one.
 *   - plain text   → emitted with Typst-special chars escaped.
 */
function convertInline(
  input: string,
  lineAt: LineAt,
  unconverted: ConversionLog,
  depth = 0,
  braces: Uint32Array | undefined = undefined,
  offset = 0,
): string {
  let out = "";
  let i = 0;
  const n = input.length;
  // #22.2 watermark: once a `\)` probe comes up empty, every LATER opener probes
  // a strict suffix of the already-failed range and must come up empty too — so
  // a hostile "\\(\\(\\(…" run scans the input ONCE, not once per opener (the
  // per-opener rescan was O(n²) time).
  let noInlineMathClose = false;
  const mathLineAt =
    (start: number): LineAt =>
    (at) =>
      lineAt(offset + start + at);

  while (i < n) {
    const ch = input[i]!;

    // LaTeX comment: drop the remainder of the line (a real `%` is `\%`).
    if (ch === "%") {
      const next = input.indexOf("\n", i);
      if (next < 0) break;
      i = next;
      continue;
    }

    // Inline math: pass through, delimiters included. The body is neutralized
    // by `escapeTypstMathBody` so a crafted `#` cannot go ACTIVE inside the
    // emitted Typst math; real LaTeX math is byte-identical ($/# are TeX
    // specials and only appear escaped there).
    if (ch === "$") {
      let close = -1;
      for (let j = i + 1; j < input.length; j++) {
        if (input[j] === "\\") j++;
        else if (input[j] === "$") { close = j; break; }
      }
      if (close !== -1) {
        out += `$${escapeTypstMathBody(reviewedMath(input.slice(i + 1, close), mathLineAt(i + 1), unconverted))}$`;
        i = close + 1;
        continue;
      }
      // Unterminated `$`: treat as a literal, escaped dollar.
      out += "\\$";
      i++;
      continue;
    }

    if (ch === "\\") {
      // Line break: `\\` → a literal backslash (Typst's line break).
      if (input[i + 1] === "\\") {
        out += "\\";
        i += 2;
        // Typst breaks the line only at a backslash that whitespace follows.
        if (i < n ? !/\s/.test(input[i]!) : depth > 0) out += " ";
        continue;
      }
      // Inline math in `\( … \)` form (the LaTeX2e idiom, common in real
      // papers): normalize to `$ … $`, body passed through (neutralized) — the
      // same contract as `$…$`. Found by the real-corpus pass: this previously
      // degraded to a bare-backslash unknown-command per delimiter.
      if (input[i + 1] === "(") {
        const close = noInlineMathClose ? -1 : input.indexOf("\\)", i + 2);
        if (close !== -1) {
          out += `$${escapeTypstMathBody(reviewedMath(input.slice(i + 2, close), mathLineAt(i + 2), unconverted))}$`;
          i = close + 2;
          continue;
        }
        noInlineMathClose = true;
      }
      // Escaped special char in LaTeX (e.g. \%, \&, \#, \_, \$): emit the literal
      // character, Typst-escaped where required.
      const esc = input[i + 1];
      if (esc !== undefined && /[%&#_${}~^]/.test(esc)) {
        out += escapeChar(esc);
        i += 2;
        continue;
      }

      // Nested wraps share one index of brace pairs. Without it, a long
      // argument would be scanned again at each level up to the depth cap.
      if (!braces && input.length > 4096) braces = bracePairs(input);
      const cmd = parseCommand(input, i, braces, offset);
      if (cmd) {
        out += renderCommand(
          cmd,
          lineAt,
          offset + i,
          unconverted,
          depth,
          braces,
          offset,
        );
        i = cmd.end;
        continue;
      }

      // A bare backslash we don't understand: report and keep it literally. The
      // snippet is EXCERPTED (#22.2): keeping the whole remainder per occurrence
      // let a hostile run of bare backslashes accumulate O(n²) snippet bytes.
      unconverted.push({
        kind: "unknown-command",
        line: lineAt(offset + i),
        snippet: snippetExcerpt(input.slice(i, i + MAX_SNIPPET_CHARS + 1)),
      });
      // The backslash must not take the escape of a special character after it.
      out += TYPST_SPECIAL.has(esc ?? "") ? "\\\\" : "\\";
      i++;
      if (i === n && depth > 0) out += " ";
      continue;
    }

    // Plain character: escape if Typst-special.
    out += escapeCharAt(input, i);
    i++;
  }

  return out;
}

interface ParsedCommand {
  name: string;
  /** The brace argument body (empty string if the command took none). */
  arg: string;
  /** True if the command had a `{…}` argument. */
  hadArg: boolean;
  /** Index in the source just past the command (and its argument). */
  end: number;
  /** The full raw command text, for honest reporting. */
  raw: string;
}

/**
 * Parse a `\name` or `\name{arg}` starting at the backslash `at`. The argument is
 * read brace-balanced. Returns null if there is no command name after the slash.
 */
function parseCommand(input: string, at: number, braces: Uint32Array | undefined, offset: number): ParsedCommand | null {
  let j = at + 1;
  const nameStart = j;
  while (j < input.length && /[a-zA-Z]/.test(input[j]!)) j++;
  if (j === nameStart) return null;
  const name = input.slice(nameStart, j);

  // An optional `[...]` argument (e.g. \item[x]) is skipped over for known cmds.
  // A `{...}` argument is read brace-balanced.
  if((name==="cite"||name==="ref"||name==="eqref") && input[j]==="["){
    const option=/\[[^\]\n]*\](?:\[[^\]\n]*\])?\{[^{}]*\}/y;
    option.lastIndex=j;
    const retained=option.exec(input);
    if(retained)return {name,arg:retained[0],hadArg:true,end:option.lastIndex,raw:input.slice(at,option.lastIndex)};
  }
  if (input[j] === "{") {
    const end = braces ? braces[offset + j]! - offset : 0;
    const body = !braces ? readBraceBalanced(input, j) :
      end > j && end <= input.length ? { inner: input.slice(j + 1, end - 1), end } : null;
    if (body) {
      return {
        name,
        arg: body.inner,
        hadArg: true,
        end: body.end,
        raw: input.slice(at, body.end),
      };
    }
  }
  return { name, arg: "", hadArg: false, end: j, raw: input.slice(at, j) };
}

// Each opening brace points back to its parent until paired, then records
// the exclusive end. Unmatched braces keep a value <= their own index.
function bracePairs(input: string): Uint32Array {
  const end = new Uint32Array(input.length);
  let top = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "\\") { i++; continue; }
    if (input[i] === "{") {
      end[i] = top;
      top = i + 1;
    } else if (input[i] === "}" && top) {
      const open = top - 1;
      top = end[open]!;
      end[open] = i + 1;
    }
  }
  return end;
}

/** Read a brace-balanced `{ … }` starting at the `{` index `open`. */
function readBraceBalanced(input: string, open: number): { inner: string; end: number } | null {
  let depth = 0;
  for (let i = open; i < input.length; i++) {
    const c = input[i];
    if (c === "\\") { i++; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return { inner: input.slice(open + 1, i), end: i + 1 };
    }
  }
  return null;
}

/** The inline markup commands we translate, each wrapping its (inline) argument. */
const WRAP_COMMANDS: Record<string, { open: string; close: string }> = {
  textbf: { open: "*", close: "*" },
  textit: { open: "_", close: "_" },
  emph: { open: "_", close: "_" },
  texttt: { open: "`", close: "`" },
};

/**
 * Render a parsed command. Known wrapping commands recurse on their argument;
 * `texttt` keeps its body literal (raw block). Unknown commands are reported and
 * their raw text is passed through (with a TODO marker for cite/ref) so content
 * is never silently dropped.
 */
function renderCommand(
  cmd: ParsedCommand,
  lineAt: LineAt,
  at: number,
  unconverted: ConversionLog,
  depth: number,
  braces: Uint32Array | undefined,
  offset: number,
): string {
  const wrap = WRAP_COMMANDS[cmd.name];
  if (wrap && cmd.hadArg) {
    // Depth guard (#22.2): a hostile nest like \textbf{\textbf{…}} recurses per
    // level and would overflow the stack. Past the cap, stop recursing — keep the
    // body as escaped literal text (content preserved) and report the truncation.
    if (depth >= MAX_INLINE_DEPTH) {
      unconverted.push({
        kind: "nesting-too-deep",
        line: lineAt(at),
        snippet: cmd.raw,
      });
      return escapePlain(cmd.arg);
    }
    // `texttt` is a raw (code) span — do not re-interpret its body. Render it via
    // renderInlineCode so a backtick inside the body can't break out of the span.
    if (cmd.name === "texttt") return renderInlineCode(cmd.arg.replace(/\\([%&#_${}])/g, "$1"));
    const start = offset + cmd.end - cmd.arg.length - 1;
    const body = convertInline(
      cmd.arg,
      lineAt,
      unconverted,
      depth + 1,
      braces,
      start,
    );
    return `${wrap.open}${body}${wrap.close}`;
  }

  // Citation/reference: leave a visible TODO marker and report, keeping the key.
  // #22.2 SEC-22.2-8: the arg is interpolated into a Typst block comment, so a
  // crafted cite/ref arg containing `*/` would close the comment early and let
  // the remainder become syntactically-active Typst. Neutralize `*/` (and `/*`)
  // in the emitted comment body so the marker can never break out.
  if (cmd.name === "cite" || cmd.name === "ref" || cmd.name === "eqref") {
    if (
      cmd.name !== "eqref" &&
      unconverted.options.reference &&
      /^[a-zA-Z][\w.:-]*$/.test(cmd.arg) &&
      !/[.:]$/.test(cmd.arg)
    )
      return unconverted.options.reference(cmd.name, cmd.arg, lineAt(at));
    unconverted.push({ kind: cmd.name, line: lineAt(at), snippet: cmd.raw });
    return `/* TODO ${cmd.name}: ${escapeTypstComment(cmd.arg)} */`;
  }

  // Any other command is unconverted: report it and pass the raw text through as
  // plain (escaped) text so it survives in the output.
  unconverted.push({
    kind: "unknown-command",
    line: lineAt(at),
    snippet: cmd.raw,
  });
  return escapePlain(cmd.raw);
}

// ---------------------------------------------------------------------------
// Escaping helpers
// ---------------------------------------------------------------------------

/**
 * Max characters retained in an `UnconvertedItem.snippet` ("a short literal
 * excerpt", per the interface contract). The bare-backslash report used to keep
 * the WHOLE remaining segment per occurrence, so a hostile run of unknown
 * backslashes accumulated O(n²) snippet bytes (#22.2). Longer snippets are
 * truncated with an ellipsis.
 */
const MAX_SNIPPET_CHARS = 120;

/** Truncate a snippet to MAX_SNIPPET_CHARS, appending an ellipsis when cut. */
function snippetExcerpt(s: string): string {
  return s.length <= MAX_SNIPPET_CHARS ? s : `${s.slice(0, MAX_SNIPPET_CHARS)}…`;
}

/**
 * Neutralize Typst-ACTIVE characters inside an emitted math body (#22.2, the
 * SEC-22.2-8 posture): a raw `$` terminates the Typst math block early and a
 * raw `#` invokes code mode even INSIDE math, so `\(x $ #set …$ y\)` would
 * smuggle an active `#set` into the imported document. Bare `$`/`#` become
 * `\$`/`\#` (legal Typst math escapes that render the literal character);
 * already-escaped pairs (`\$`, `\#`) and every other backslash sequence pass
 * through untouched — real LaTeX math, where `$`/`#` are TeX specials and only
 * ever appear escaped, is byte-for-byte unchanged. Applied at EVERY math
 * emission site (`$…$`, `\(…\)`, `\[…\]`, equation environments). Exported for
 * tests.
 */
export function escapeTypstMathBody(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "\\" && i + 1 < s.length) {
      out += ch + s[i + 1]!;
      i++;
      continue;
    }
    out += ch === "$" || ch === "#" ? `\\${ch}` : ch;
  }
  return out;
}

/** Escape one character if it is Typst-special; otherwise return it unchanged. */
function escapeChar(ch: string): string {
  return TYPST_SPECIAL.has(ch) ? `\\${ch}` : ch;
}

/**
 * Escape the character at `i` of a plain string. Two slashes outside a web address
 * would start a Typst comment and hide the rest of the line.
 */
function escapeCharAt(s: string, i: number): string {
  if (
    s[i] === "/" &&
    s[i + 1] === "/" &&
    !/https?:\S*$/.test(s.slice(Math.max(0, i - 200), i))
  )
    return "\\/";
  return escapeChar(s[i]!);
}

/** Escape every Typst-special character in a plain string. */
function escapePlain(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) out += escapeCharAt(s, i);
  return out;
}

/**
 * Neutralize Typst block-comment delimiters in a string destined for the body
 * of an emitted `/* … *​/` comment (#22.2 SEC-22.2-8). A raw `*​/` in the body
 * would terminate the comment early and let the rest become active Typst; a raw
 * `/​*` could open a nested comment. We break both pairs by inserting a benign
 * space between the two characters, so `*​/` → `* /` and `/​*` → `/ *`. Output is
 * unchanged for any body that contains no comment delimiter. Exported for tests.
 */
export function escapeTypstComment(s: string): string {
  return s.replace(/\*\//g, "* /").replace(/\/\*/g, "/ *");
}

/**
 * Escape a string for safe interpolation inside a Typst double-quoted STRING
 * literal (#22.2 SEC-22.2-8). A raw `"` would close the literal and a raw `\`
 * could start an escape sequence, either of which lets a crafted include/bib
 * path inject syntactically-active Typst. Backslash MUST be escaped first so we
 * don't double-escape the backslash we add for the quote. Output is unchanged
 * for any string with no `"` or `\`. Exported for tests / reuse by the importer.
 */
export function escapeTypstString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
