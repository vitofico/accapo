/**
 * Roadmap #15.1 — Markdown → Typst core (the import wedge). PURE, offline,
 * framework-free, deterministic.
 *
 * This is a hand-rolled line/inline scanner in the house style (see labels.ts /
 * citation.ts) — NOT a markdown library. It maps the common CommonMark-ish subset
 * to Typst source and, crucially, is HONEST about what it cannot map: any
 * construct we choose not to fully support is passed through best-effort AND
 * recorded as an `UnmappedConstruct` so the importer can surface the loss rather
 * than silently dropping content.
 *
 * Scope (deliberately small and deterministic):
 *   - ATX headings `#`..`######`         → `=`..`======`
 *   - headings underlined with `=` / `-` → `=` / `==`
 *   - front matter: the title            → `=`, when the text has no such heading
 *   - `**bold**` / `__bold__`            → `*bold*`
 *   - `*em*` / `_em_`                    → `_em_`
 *   - `***both***`                       → `*_both_*`
 *   - `~~struck~~`                       → `#strike[struck]`
 *   - inline `` `code` ``                → Typst raw `` `code` `` (verbatim)
 *   - fenced ```` ```lang … ``` ````     → Typst raw block (body verbatim)
 *   - unordered `-`/`*`/`+`              → `-`
 *   - ordered `1.` / `1)`                → `+`
 *   - `[text](url)`, `<url>`, `<a@b.c>`  → `#link("url")[text]`
 *   - `> quote`                          → `#quote(block: true)[…]`
 *   - `<!-- comment -->`                 → a Typst comment
 *   - `---` / `* * *` (horizontal rule)  → `#line(length: 100%)`
 *   - paragraphs preserved; hard breaks (two trailing spaces or `\`) → Typst `\`
 *   - `&amp;`, `&#233;` and the like     → the character
 *   - literal text runs escaped so Typst specials round-trip
 *
 * UNMAPPED (recorded, best-effort passthrough): pipe tables, images
 * `![alt](url)` / `![alt][label]`, footnotes (`[^id]` refs + `[^id]: …`
 * definitions), reference-style links (`[text][label]` + `[label]: url`
 * definitions), front matter keys other than the title, and raw HTML blocks. These
 * are intentionally lossy.
 *
 * No DOM, no network, no deps.
 */
import {
  endsInAddress,
  escapeTypstComment,
  escapeTypstMathBody,
  inlineCall,
  LINE_START_MARKER,
} from "./latex-to-typst.js";

/** A construct the converter could not faithfully map — surfaced honestly. */
export interface UnmappedConstruct {
  /** Coarse classification: "table" | "image" | "html" | "footnote" | … */
  kind: string;
  /** 1-based source line where the construct begins. */
  line: number;
  /** A short literal excerpt of the offending source. */
  snippet: string;
}

export interface MdConvertResult {
  typst: string;
  unmapped: UnmappedConstruct[];
}

// ---------------------------------------------------------------------------
// Text-run escaping
// ---------------------------------------------------------------------------

/** Typst-special characters that must be backslash-escaped in literal text. */
const TYPST_SPECIALS = new Set([
  "#",
  "$",
  "*",
  "_",
  "@",
  "<",
  "\\",
  "`",
  "[",
  "]",
  "~",
]);

/**
 * Maximum inline recursion depth (#22.2 hardening). `convertInline` recurses for
 * each nested emphasis / strong / link, so a hostile `[[[…](u)](u)](u)` or
 * `_a_a…x…a_a_` nest scales recursion with nesting depth and would overflow the
 * call stack — an unhandled `RangeError` that crashes the otherwise-throwless
 * import. No real Markdown nests inline spans anywhere near this; at the cap we
 * stop interpreting nested spans and keep the inner run as escaped literal text
 * (content preserved). The bound is far above any legitimate nesting and far
 * below the stack limit.
 */
const MAX_INLINE_DEPTH = 200;

/**
 * Escape Typst-special chars in a literal text run so the text round-trips as
 * plain content. Applied ONLY to text outside inline code / links / emphasis
 * (those are emitted as already-valid Typst). `startsLine` says whether the run
 * begins where Typst looks for a heading or a list marker.
 */
export function escapeTypstText(text: string, startsLine = true): string {
  let out = "";
  for (const ch of text) {
    if (TYPST_SPECIALS.has(ch)) out += "\\";
    out += ch;
  }
  return out
    .replace(/(?<!:)\/\//g, "\\/\\/")
    .replaceAll("/*", "\\/*")
    .replace(LINE_START_RE, (marker, space: string, start: string, at: number) =>
      at > 0 || startsLine ? `${space}${start.slice(0, -1)}\\${start.at(-1)}` : marker,
    );
}

const LINE_START_RE = new RegExp(`^([ \\t]*)(${LINE_START_MARKER.source})`, "gm");

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: "\u00a0",
  copy: "©",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};

/** Decode the character references of HTML. An unknown or invalid one stays as written. */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-z]{2,6}));/g,
    (source, decimal?: string, hex?: string, name?: string) => {
      if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name]! : source;
      const code = decimal ? Number(decimal) : parseInt(hex!, 16);
      return code < 0x20 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
        ? source
        : String.fromCodePoint(code);
    },
  );
}

// ---------------------------------------------------------------------------
// Inline scanner
// ---------------------------------------------------------------------------

/**
 * Convert a run of inline Markdown to Typst: a line, or the joined lines of a
 * paragraph, because a span can cross a line break. Records any inline-level
 * unmapped constructs (images); the run starts on `firstLine`. Block constructs
 * are handled by the line scanner.
 */
function convertInline(
  text: string,
  firstLine: number,
  unmapped: UnmappedConstruct[],
  depth = 0,
  allowLinks = true,
  startsLine = true,
): string {
  let out = "";
  let literal = ""; // pending plain-text run awaiting escape
  const n = text.length;
  let i = 0;
  // Past the recursion cap, stop interpreting nested spans: the marker char falls
  // through to the literal run below, so content is preserved without recursing.
  // NOTE: this cap is belt-and-suspenders — the inline matcher uses `indexOf` to
  // find the NEAREST closing marker, so emphasis/strong/link spans match
  // innermost-first and DO NOT nest from the outside in (`_a…_…a_` recurses to
  // depth 1, not depth n). The cap exists so any future matcher change can't
  // reintroduce an unbounded-recursion DoS; in practice it is never reached, which
  // is why (unlike latexToTypst's genuine `\textbf{…}` nesting) no truncation item
  // is recorded here.
  const canRecurse = depth < MAX_INLINE_DEPTH;

  // #22.2 — precomputed ascending positions of `]` and `)`: every bracket-shaped
  // probe (links, images, footnotes, reference links) binary-searches this index
  // via `nextAt` instead of rescanning the suffix with `indexOf`. A hostile run
  // of unclosed openers ("[^[^[^…", "[a](" × n) previously made EACH `[` scan to
  // the end of the input — O(n²), a real browser hang at ~100k chars; the index
  // makes the whole scan O(n log n) worst case with byte-identical output. Built
  // once per call; a recursive call builds its own over the (strictly smaller,
  // depth-capped) inner text.
  const closeBrackets: number[] = [];
  // Pair delimiters once so nested labels and URLs do not rescan suffixes.
  const ends = new Map<number, number>();
  const brackets: number[] = [], parens: number[] = [];
  const ticks = new Map<number, number>();
  for (let k = 0; k < n; k++) {
    const c = text[k];
    if (c === "\\") { k++; continue; }
    if (c === "`") {
      const start = k;
      while (text[k + 1] === c) k++;
      const width = k + 1 - start;
      const previous = ticks.get(width);
      if (previous !== undefined) ends.set(previous, start);
      ticks.set(width, start);
    } else if (c === "[") brackets.push(k);
    else if (c === "(") parens.push(k);
    else if (c === "]") {
      closeBrackets.push(k);
      if (brackets.length) ends.set(brackets.pop()!, k);
    } else if (c === ")" && parens.length) ends.set(parens.pop()!, k);
  }
  const emit = (markup: string, isComment = false): void => {
    if (literal) {
      // A slash would join a star or a second slash into the start of a comment.
      const slash = literal.endsWith("/") && /^[*/]/.test(markup);
      out += slash ? escapeTypstText(literal.slice(0, -1), startsLine) + "\\/" : escapeTypstText(literal, startsLine);
      startsLine = /\n[ \t]*$/.test(literal) || (startsLine && !literal.trim());
      literal = "";
    }
    out += markup;
    // What follows a comment can still start a line.
    startsLine = markup.endsWith("\n") || (isComment && startsLine);
  };
  /** The source line of `at`; callers only move forward. */
  let lineNo = firstLine;
  let counted = 0;
  const lineAt = (at: number): number => {
    for (; counted < at; counted++) if (text[counted] === "\n") lineNo++;
    return lineNo;
  };
  let noCommentEnd = false;

  // Typst reads a short marker between two letters as text and takes the one after
  // a web address into the address, so there the call form opens the span instead.
  // Next to a slash or a comment the star of bold text would end a comment.
  const callForm = (start: number, width: number, close: number): boolean => {
    const end = close + width;
    return (
      WORD_BEFORE_RE.test(text.slice(Math.max(0, start - 2), start)) ||
      WORD_AFTER_RE.test(text.slice(end, end + 2)) ||
      endsInAddress(text.slice(start + width, close)) ||
      (width > 1 &&
        (SLASH_RE.test(text.slice(start + width, start + width + 6)) ||
          text[close - 1] === "/" ||
          SLASH_RE.test(text.slice(end, end + 6))))
    );
  };
  // `snake_case`: an underscore between two letters never marks emphasis. Once a
  // marker finds no closing one, no later opener can find one either.
  const unclosed = new Set<string>();
  const closingMarker = (marker: string, start: number): number => {
    const from = start + marker.length;
    if (marker[0] !== "_") return text.indexOf(marker, from);
    if (
      unclosed.has(marker) ||
      WORD_BEFORE_RE.test(text.slice(Math.max(0, start - 2), start))
    )
      return -1;
    let close = text.indexOf(marker, from);
    while (
      close !== -1 &&
      (WORD_AFTER_RE.test(text.slice(close + marker.length, close + marker.length + 2)) ||
        (marker === "_" && /\s/.test(text[close - 1]!)))
    )
      close = text.indexOf(marker, close + marker.length);
    if (close === -1) unclosed.add(marker);
    return close;
  };

  while (i < n) {
    const ch = text[i]!;

    // Hard break: a backslash or two spaces at the end of a line.
    if (text.startsWith("\\\n", i) || text.startsWith("  \n", i)) {
      emit(" \\\n");
      i = text.indexOf("\n", i) + 1;
      continue;
    }

    // Backslash-escaped char in source: take the next char literally.
    if (ch === "\\" && i + 1 < n && /[!-/:-@\[-`{-~]/.test(text[i + 1]!)) {
      literal += text[i + 1]!;
      i += 2;
      continue;
    }

    // Inline code span: `...` — emitted verbatim as Typst raw (no escaping).
    if (ch === "`") {
      let end = i + 1;
      while (text[end] === "`") end++;
      const width = end - i;
      const close = ends.get(i);
      if (close === undefined) {
        literal += text.slice(i, end);
        i = end;
      } else {
        const code = text.slice(end, close).replace(/ *\n/g, " ").replace(/^ (.*\S.*) $/, "$1");
        emit(width === 1 && code.length ? "`" + code + "`" : inlineCall("#raw(" + typstString(code) + ")", text, close + width));
        i = close + width;
      }
      continue;
    }
    if (ch === "$") {
      const m = matchInlineMath(text, i);
      if (m) {
        emit(m.display
          ? `$ ${escapeTypstMathBody(m.body)} $`
          : `$${escapeTypstMathBody(m.body)}$`);
        i = m.end;
        continue;
      }
    }

    if (ch === "&") {
      const entity = /^&[#\w]{2,8};/.exec(text.slice(i, i + 10))?.[0];
      if (entity) {
        literal += decodeEntities(entity);
        i += entity.length;
        continue;
      }
    }

    if (ch === "<") {
      // Comment: kept in the source, absent from the page.
      if (!noCommentEnd && text.startsWith("<!--", i)) {
        const close = text.indexOf("-->", i + 4);
        if (close !== -1) {
          emit(typstComment(text.slice(i + 4, close)), true);
          i = close + 3;
          continue;
        }
        noCommentEnd = true;
      }
      AUTOLINK_RE.lastIndex = i;
      const link = allowLinks ? AUTOLINK_RE.exec(text) : null;
      if (link) {
        const url = link[1] ?? `mailto:${link[2]!}`;
        emit(inlineCall(`#link(${typstString(decodeEntities(url))})`, text, AUTOLINK_RE.lastIndex));
        i = AUTOLINK_RE.lastIndex;
        continue;
      }
    }

    // Image: ![alt](url) — UNMAPPED. Record and pass the raw token through as text.
    if (ch === "!" && text[i + 1] === "[") {
      const m = matchLink(text, i + 1, ends);
      if (m) {
        const raw = text.slice(i, m.end);
        unmapped.push({ kind: "image", line: lineAt(i), snippet: raw });
        literal += raw;
        i = m.end;
        continue;
      }
      // Reference-style image: ![alt][label] — UNMAPPED, recorded under its OWN
      // kind so the loss report doesn't mislabel an image as a link.
      const closeAlt = nextAt(closeBrackets, i + 2);
      if (closeAlt !== -1 && text[closeAlt + 1] === "[") {
        const closeLabel = nextAt(closeBrackets, closeAlt + 2);
        if (closeLabel !== -1) {
          const raw = text.slice(i, closeLabel + 1);
          unmapped.push({ kind: "reference-image", line: lineAt(i), snippet: raw });
          literal += raw;
          i = closeLabel + 1;
          continue;
        }
      }
    }

    // Footnote reference: [^id] — UNMAPPED (the header always claimed footnotes
    // were recorded, but no detection existed before the real-corpus pass; this
    // closes that honesty gap). Recorded and passed through as escaped text.
    if (ch === "[" && text[i + 1] === "^") {
      const close = nextAt(closeBrackets, i + 2);
      if (close !== -1) {
        const raw = text.slice(i, close + 1);
        unmapped.push({ kind: "footnote", line: lineAt(i), snippet: raw });
        literal += raw;
        i = close + 1;
        continue;
      }
    }

    // Reference-style link: [text][label] — UNMAPPED (definitions are not
    // resolved). Recorded and passed through as escaped text so nothing is lost.
    if (ch === "[") {
      const closeBracket = nextAt(closeBrackets, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "[") {
        const closeLabel = nextAt(closeBrackets, closeBracket + 2);
        if (closeLabel !== -1) {
          const raw = text.slice(i, closeLabel + 1);
          unmapped.push({ kind: "reference-link", line: lineAt(i), snippet: raw });
          literal += raw;
          i = closeLabel + 1;
          continue;
        }
      }
    }

    // Link: [text](url) → #link("url")[text]
    if (ch === "[" && allowLinks && canRecurse) {
      const m = matchLink(text, i, ends);
      if (m) {
        const inner = convertInline(m.text, lineAt(i), unmapped, depth + 1, false);
        emit(inlineCall(`#link(${typstString(decodeEntities(m.url))})[${inner}]`, text, m.end));
        i = m.end;
        continue;
      }
    }

    // Strong and emphasized: ***...*** or ___...___
    if (canRecurse && (ch === "*" || ch === "_") && THREE_MARKERS_RE.test(text.slice(i, i + 4))) {
      const close = closingMarker(ch.repeat(3), i);
      if (close !== -1 && !/\s/.test(text[close - 1]!)) {
        const call = callForm(i, 3, close);
        const inner = convertInline(text.slice(i + 3, close), lineAt(i), unmapped, depth + 1, allowLinks, call);
        emit(call
          ? inlineCall(`#strong[#emph[${inner}]]`, text, close + 3)
          : `*_${inner}_*`);
        i = close + 3;
        continue;
      }
    }

    // Strong: **...** or __...__
    if (canRecurse && (ch === "*" || ch === "_") && text[i + 1] === ch) {
      const marker = ch + ch;
      const close = /\s/.test(text[i + 2] ?? " ") ? -1 : closingMarker(marker, i);
      if (close !== -1) {
        const call = callForm(i, 2, close);
        const inner = convertInline(text.slice(i + 2, close), lineAt(i), unmapped, depth + 1, allowLinks, call);
        emit(call
          ? inlineCall(`#strong[${inner}]`, text, close + 2)
          : `*${inner}*`);
        i = close + 2;
        continue;
      }
      if (ch === "_") {
        literal += marker;
        i += 2;
        continue;
      }
    }

    // Strikethrough: ~~...~~
    if (canRecurse && ch === "~" && text[i + 1] === "~") {
      const close = text.indexOf("~~", i + 2);
      const struck = close === -1 ? "" : text.slice(i + 2, close);
      if (struck && struck.trim() === struck) {
        const inner = convertInline(struck, lineAt(i), unmapped, depth + 1, allowLinks);
        emit(inlineCall(`#strike[${inner}]`, text, close + 2));
        i = close + 2;
        continue;
      }
    }

    // Emphasis: *...* or _..._
    if (canRecurse && (ch === "*" || ch === "_")) {
      const close = closingMarker(ch, i);
      if (close !== -1 && close > i + 1 && !/\s/.test(text[i + 1]!) && !/\s/.test(text[close - 1]!)) {
        const call = callForm(i, 1, close);
        const inner = convertInline(text.slice(i + 1, close), lineAt(i), unmapped, depth + 1, allowLinks, call);
        emit(call
          ? inlineCall(`#emph[${inner}]`, text, close + 1)
          : `_${inner}_`);
        i = close + 1;
        continue;
      }
    }

    literal += ch;
    i++;
  }

  emit("");
  return out;
}

interface MathMatch {
  body: string;
  /** Index just past the closing delimiter. */
  end: number;
  /** Display (`$$…$$`) vs inline (`$…$`). */
  display: boolean;
}

/**
 * Match markdown math starting at a `$` (`text[i] === "$"`). `$$…$$` is display
 * math; `$…$` is inline. The inline form uses the Pandoc-ish rule that the `$`
 * delimiters must NOT have whitespace just inside them — this keeps `$5 and $10`
 * (currency) and a stray unterminated `$` from being read as math (the caller
 * then escapes them). Math ends on its own line, so that two prices on different
 * lines stay prices. Returns null when no well-formed math opens here. Uses
 * `indexOf` only (no backtracking) so it stays linear on hostile input.
 */
function matchInlineMath(text: string, i: number): MathMatch | null {
  if (text[i + 1] === "$") {
    const close = text.indexOf("$$", i + 2);
    const body = text.slice(i + 2, close);
    if (close === -1 || body.includes("\n")) return null;
    return { body, end: close + 2, display: true };
  }
  const next = text[i + 1];
  if (next === undefined || next === " " || next === "\t") return null;
  const close = text.indexOf("$", i + 1);
  if (close === -1) return null;
  const before = text[close - 1];
  if (before === " " || before === "\t") return null;
  const body = text.slice(i + 1, close);
  if (body === "" || body.includes("\n")) return null;
  return { body, end: close + 1, display: false };
}

interface LinkMatch {
  text: string;
  url: string;
  /** Index just past the closing `)`. */
  end: number;
}

/**
 * Match a `[text](url)` link starting at `start` (which must point at `[`).
 * Returns null if the shape is not a complete link. Close positions come from
 * the caller's precomputed `]`/`)` index (see convertInline) so a failing match
 * costs O(log n), never a suffix rescan.
 */
function matchLink(
  s: string,
  start: number,
  ends: Map<number, number>,
): LinkMatch | null {
  if (s[start] !== "[") return null;
  const closeBracket = ends.get(start);
  if (closeBracket === undefined || s[closeBracket + 1] !== "(") return null;
  const closeParen = ends.get(closeBracket + 1);
  if (closeParen === undefined) return null;
  const destination = s.slice(closeBracket + 2, closeParen).trim();
  const url = destination.replace(/\s+(?:"[^"]*"|'[^']*'|\([^()]*\))$/, "").replace(/^<(.*)>$/, "$1");
  if (url.includes("\n")) return null;
  return { text: s.slice(start + 1, closeBracket), url, end: closeParen + 1 };
}

/**
 * First value in ascending `positions` that is ≥ `from`, else -1 (binary
 * search). The shared probe primitive behind the #22.2 close-position index.
 */
function nextAt(positions: number[], from: number): number {
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (positions[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < positions.length ? positions[lo]! : -1;
}

/** Render a JS string as a Typst double-quoted string literal. */
function typstString(value: string): string {
  return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function typstComment(body: string): string {
  return `/* ${escapeTypstComment(body.trim())} */`;
}

// ---------------------------------------------------------------------------
// Block / line scanner
// ---------------------------------------------------------------------------

const ATX_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
// The line under a heading: `=` for the first level, `-` for the second.
const UNDERLINE_RE = /^ {0,3}(?:=+|-+)\s*$/;
const UL_RE = /^[-*+]\s+(.*)$/;
const OL_RE = /^\d+[.)]\s+(.*)$/;
// Indent-aware list item: leading whitespace (G2 nesting), an unordered (-/*/+)
// or ordered (`1.`, `1)`) marker, then the content. Used INSIDE a list block so an
// indented sub-item is preserved as a nested Typst list instead of degrading.
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])(\s+)(.*)$/;
// Cap nesting depth so a pathologically deep indent ladder can't emit unbounded
// indentation; far beyond any real document.
const MAX_LIST_DEPTH = 32;
// The same for quotations inside quotations.
const MAX_QUOTE_DEPTH = 32;
const COMMENT_START_RE = /^<!--/;
// A line that opens a `$$ … $$` display-math block (G2).
const DISPLAY_MATH_RE = /^\$\$(.*)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^(`{3,}|~{3,})(.*)$/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
// `<https://…>` and `<name@host>` are links, not tags.
const HTML_BLOCK_RE = /^\s*<\/?[a-zA-Z](?![^\s>]*(?::\/\/|@))[^>]*>/;
const AUTOLINK_RE = /<(?:(https?:\/\/[^\s<>]+)|(?:mailto:)?([^\s<>@:]+@[\w.-]+))>/iy;
const THREE_MARKERS_RE = /^([*_])\1\1(?!\1)\S/;
// A footnote (`[^id]: …`) or reference-link (`[label]: url`) DEFINITION line.
// Group 1 captures the `^` that distinguishes a footnote from a link label.
const DEF_LINE_RE = /^\[(\^?)[^\]]+\]:\s/;

const SLASH_RE = /^(?:\\?\/|<!--|&#(?:47|x2f);)/i;
const WORD_BEFORE_RE = /[\p{L}\p{N}]$/u;
const WORD_AFTER_RE = /^[\p{L}\p{N}]/u;

const YAML_KEY_RE = /^["']?([\p{L}\p{N}_.-]+)["']?\s*:(?:\s+(.*))?$/u;

/**
 * Read the YAML block that Obsidian, Jekyll and Pandoc put at the top of a file.
 * Null when the first line is an ordinary rule.
 */
function readFrontMatter(
  lines: string[],
): {
  keys: UnmappedConstruct[];
  title: { key: UnmappedConstruct; text: string } | null;
  next: number;
} | null {
  if (lines[0]!.trim() !== "---") return null;
  const keys: UnmappedConstruct[] = [];
  let title: { key: UnmappedConstruct; text: string } | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    if (line === "---" || line === "...")
      return keys.length ? { keys, title, next: i + 1 } : null;
    if (!line || line.startsWith("#")) continue;
    const key = YAML_KEY_RE.exec(line);
    if (key) {
      const item = { kind: "front-matter", line: i + 1, snippet: line };
      keys.push(item);
      // A value that goes on below, or is no plain scalar, is only reported.
      if (key[1] === "title" && !/^(?:\s+\S|- )/.test(lines[i + 1] ?? "")) {
        const text = yamlScalar(key[2] ?? "");
        title = text ? { key: item, text } : null;
      }
    } else if (!keys.length || !/^(?:\s|- |-$)/.test(line)) return null;
  }
  return null;
}

/** The text of a one-line YAML scalar, or "" for any other value. */
function yamlScalar(value: string): string {
  const quoted = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)')\s*(?:#.*)?$/.exec(value);
  if (quoted)
    return (
      quoted[1]?.replace(/\\(["\\])/g, "$1") ?? quoted[2]!.replaceAll("''", "'")
    ).trim();
  return /^["'[{|>&*!%@`#]/.test(value) ? "" : value.replace(/\s#.*$/, "").trim();
}

/**
 * Emit a fenced code block as a Typst raw block WITHOUT letting the captured
 * body break out of the fence. Mirrors latex-to-typst.ts:renderRawBlock — the
 * backtick fence is chosen STRICTLY LONGER than the longest backtick run in the
 * body (so no interior line can match or exceed it), the SAME fence opens and
 * closes, and backticks are stripped from the lang tag so the opening line
 * can't carry a stray fence. Without this a crafted body (a `~~~`-fenced block
 * containing a ``` line, or a ` ```typst ` line) would terminate the raw block
 * early and land following `#set`/`#show` lines OUTSIDE it as active Typst —
 * defeating the converter's "everything inert" contract. (SEC: md-import
 * Typst breakout.) Normal bodies (no backtick run ≥ 3) are byte-for-byte
 * unchanged: the fence stays a plain 3-backtick pair.
 */
function renderRawFence(bodyLines: string[], lang: string): string {
  let longest = 0;
  for (const line of bodyLines) {
    let run = 0;
    for (const ch of line) {
      if (ch === "`") {
        run++;
        if (run > longest) longest = run;
      } else {
        run = 0;
      }
    }
    // A newline always breaks a backtick run, so runs never span lines.
  }
  const fence = "`".repeat(Math.max(3, longest + 1));
  const safeLang = lang.replace(/`/g, "");
  return [fence + safeLang, ...bodyLines, fence].join("\n");
}

/**
 * Convert CommonMark-ish Markdown to Typst. Deterministic; never throws.
 */
export function markdownToTypst(md: string): MdConvertResult {
  const unmapped: UnmappedConstruct[] = [];
  const lines = md.split("\n").map((line) => line.replace(/\r$/, ""));
  const frontMatter = readFrontMatter(lines);
  const start = frontMatter?.next ?? 0;
  const blocks = convertBlocks(lines.slice(start), start + 1, unmapped, 0);

  // Text that begins with `= ` is escaped, so this finds real headings only.
  const title = blocks.some((block) => block.startsWith("= ")) ? null : frontMatter?.title;
  if (title) blocks.unshift("= " + escapeTypstText(title.text, false));
  const keys = frontMatter?.keys.filter((key) => key !== title?.key) ?? [];
  return { typst: blocks.join("\n\n"), unmapped: [...keys, ...unmapped] };
}

/** Convert `lines`, the first of which is source line `firstLine`, to Typst blocks. */
function convertBlocks(
  lines: string[],
  firstLine: number,
  unmapped: UnmappedConstruct[],
  quoteDepth: number,
): string[] {
  const blocks: string[] = [];
  const pushHeading = (level: number, text: string, lineNo: number): void => {
    blocks.push("=".repeat(level) + " " + convertInline(text, lineNo, unmapped, 0, true, false));
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const lineNo = firstLine + i;
    const trimmed = line.trim();

    // Blank line — block separator; collapse runs.
    if (trimmed === "") {
      i++;
      continue;
    }

    // Fenced code block: capture verbatim until the closing fence.
    const fence = trimmed.match(FENCE_RE);
    if (fence) {
      const marker = fence[1]!;
      const lang = fence[2]!.trim();
      const body: string[] = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const inner = lines[j]!;
        if (inner.trim().startsWith(marker) && [...inner.trim()].every(c => c === marker[0])) {
          closed = true;
          break;
        }
        body.push(inner);
        j++;
      }
      blocks.push(renderRawFence(body, lang));
      i = closed ? j + 1 : j; // skip closing fence if present
      continue;
    }

    // Display-math block: `$$ … $$` (G2). Passed through as Typst display math
    // (`$ … $`), body neutralized — same policy as inline `$…$`. Handles both the
    // single-line `$$x$$` form and a multi-line block closed by a later `$$`.
    const displayMath = trimmed.match(DISPLAY_MATH_RE);
    if (displayMath) {
      const first = displayMath[1]!;
      const firstTrimmed = first.trimEnd();
      const closeAt = firstTrimmed.indexOf("$$");
      if (closeAt >= 0) {
        // Single line: `$$ body $$`.
        const mathBody = firstTrimmed.slice(0, closeAt).trim();
        blocks.push(`$ ${escapeTypstMathBody(mathBody)} $`);
        const tail = firstTrimmed.slice(closeAt + 2).trim();
        if (tail) blocks.push(convertInline(tail, lineNo, unmapped));
        i++;
        continue;
      }
      // Multi-line: collect until a line containing the closing `$$`.
      const bodyLines: string[] = first.trim() === "" ? [] : [first];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const cur = lines[j]!;
        const close = cur.indexOf("$$");
        if (close !== -1) {
          if (cur.slice(0, close).trim() !== "") bodyLines.push(cur.slice(0, close));
          closed = true;
          break;
        }
        bodyLines.push(cur);
        j++;
      }
      blocks.push(`$ ${escapeTypstMathBody(bodyLines.join("\n").trim())} $`);
      if (closed) {
        const last = lines[j]!;
        const tail = last.slice(last.indexOf("$$") + 2).trim();
        if (tail) blocks.push(convertInline(tail, firstLine + j, unmapped));
      }
      i = closed ? j + 1 : j;
      continue;
    }

    // Horizontal rule.
    if (HR_RE.test(trimmed)) {
      blocks.push("#line(length: 100%)");
      i++;
      continue;
    }

    // ATX heading.
    const atx = line.match(ATX_RE);
    if (atx) {
      pushHeading(atx[1]!.length, atx[2]!.replace(/\s+#+\s*$/, "").trim(), lineNo);
      i++;
      continue;
    }

    // Pipe table — UNMAPPED. Record the first row, pass the block through as text.
    if (TABLE_ROW_RE.test(line)) {
      const tableLines: string[] = [];
      let j = i;
      while (j < lines.length && TABLE_ROW_RE.test(lines[j]!)) {
        tableLines.push(lines[j]!);
        j++;
      }
      unmapped.push({
        kind: "table",
        line: lineNo,
        snippet: tableLines[0]!,
      });
      // Best-effort passthrough as escaped literal text so nothing is lost.
      blocks.push(tableLines.map((t) => escapeTypstText(t)).join("\n"));
      i = j;
      continue;
    }

    // Comment on lines of its own. One that more text follows is part of a paragraph.
    if (COMMENT_START_RE.test(line)) {
      let j = i;
      let close = line.indexOf("-->", 4);
      while (close === -1 && ++j < lines.length) close = lines[j]!.indexOf("-->");
      const tail = close === -1 ? "" : lines[j]!.slice(close + 3).trim();
      if (close !== -1 && (j > i || !tail)) {
        const body = [...lines.slice(i, j), lines[j]!.slice(0, close)].join("\n").slice(4);
        blocks.push(typstComment(body));
        if (tail) blocks.push(convertInline(tail, firstLine + j, unmapped));
        i = j + 1;
        continue;
      }
    }

    // Raw HTML block — UNMAPPED. Record and pass through as escaped text.
    if (HTML_BLOCK_RE.test(line)) {
      unmapped.push({ kind: "html", line: lineNo, snippet: trimmed });
      blocks.push(escapeTypstText(line));
      i++;
      continue;
    }

    // Footnote / reference-link definition line — UNMAPPED (definitions are not
    // resolved into Typst footnotes/links). Recorded; preserved as escaped text.
    const def = trimmed.match(DEF_LINE_RE);
    if (def) {
      unmapped.push({
        kind: def[1] === "^" ? "footnote" : "reference-link",
        line: lineNo,
        snippet: trimmed,
      });
      blocks.push(escapeTypstText(line));
      i++;
      continue;
    }

    // Blockquote — consecutive `>` lines collapse into one #quote, which holds blocks.
    if (BLOCKQUOTE_RE.test(line) && quoteDepth < MAX_QUOTE_DEPTH) {
      const quoteLines: string[] = [];
      let j = i;
      while (j < lines.length) {
        const m = lines[j]!.match(BLOCKQUOTE_RE);
        if (!m) break;
        quoteLines.push(m[1]!);
        j++;
      }
      const inner = convertBlocks(quoteLines, lineNo, unmapped, quoteDepth + 1);
      blocks.push(`#quote(block: true)[${inner.join("\n\n")}]`);
      i = j;
      continue;
    }

    // Unordered / ordered list — consecutive item lines form one list block. A
    // list starts at a top-level (unindented) item; INSIDE the block, indented
    // items become nested Typst list items (G2). Indentation widths are mapped to
    // nesting LEVELS via a stack so any consistent indent step (2, 4, tab) nests,
    // normalized to two spaces per level on output. A line that starts no item and
    // no block goes on with the item above it.
    if (UL_RE.test(line) || OL_RE.test(line)) {
      const items: { prefix: string; level: number; lineNo: number; lines: string[] }[] = [];
      const indentStack: number[] = []; // ascending indent widths → nesting depth
      let contentIndent = 0; // where the text of the last item begins
      let j = i;
      while (j < lines.length) {
        const cur = lines[j]!;
        if (HR_RE.test(cur.trim())) break;
        const m = cur.match(LIST_ITEM_RE);
        const indent = m ? m[1]!.replace(/\t/g, "    ").length : 0; // tabs → 4 cols
        // Like in a paragraph, only a 1 can start a numbered list inside the item.
        const isText = !m || (items.length > 0 && indent >= contentIndent && /^(?!1\D)\d/.test(m[2]!));
        if (isText) {
          if (isBlockStart(cur)) break;
          items.at(-1)!.lines.push(cur.trimStart());
          j++;
          continue;
        }
        contentIndent = indent + m[2]!.length + m[3]!.length;
        while (indentStack.length > 0 && indent < indentStack[indentStack.length - 1]!) {
          indentStack.pop();
        }
        if (indentStack.length === 0 || indent > indentStack[indentStack.length - 1]!) {
          indentStack.push(indent);
        }
        const level = Math.min(indentStack.length - 1, MAX_LIST_DEPTH);
        const number = /^\d+/.exec(m[2]!)?.[0];
        const marker = number ? (j === i && number !== "1" ? `${number}.` : "+") : "-";
        items.push({ prefix: "  ".repeat(level) + marker + " ", level, lineNo: firstLine + j, lines: [m[4]!] });
        j++;
      }
      blocks.push(
        items
          .map((item) =>
            item.prefix +
            convertLines(item.lines, item.lineNo, unmapped).replaceAll("\n", "\n" + "  ".repeat(item.level + 1)),
          )
          .join("\n"),
      );
      i = j;
      continue;
    }

    // Paragraph — gather consecutive non-blank, non-special lines.
    const paraLines: string[] = [];
    let j = i;
    let underline = "";
    while (j < lines.length) {
      const cur = lines[j]!;
      if (cur.trim() === "") break;
      if (paraLines.length && UNDERLINE_RE.test(cur)) {
        underline = cur.trim();
        break;
      }
      if (paraLines.length && isBlockStart(cur)) break;
      paraLines.push(cur);
      j++;
    }
    if (underline) {
      const text = paraLines.map((l) => l.trim()).join(" ");
      pushHeading(underline[0] === "=" ? 1 : 2, text, lineNo);
      i = j + 1;
      continue;
    }
    blocks.push(convertLines(paraLines, lineNo, unmapped));
    i = j;
  }
  return blocks;
}

/**
 * True when a line opens a block-level construct (so a running paragraph must
 * end before it). Keeps paragraph gathering from swallowing lists/headings/etc.
 */
function isBlockStart(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === "") return true;
  if (ATX_RE.test(line)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (FENCE_RE.test(trimmed)) return true;
  if (DISPLAY_MATH_RE.test(trimmed)) return true;
  if (UL_RE.test(line)) return true;
  // A year or `3)` at the start of a wrapped line belongs to the sentence.
  if (OL_RE.test(line) && /^1\D/.test(line)) return true;
  if (COMMENT_START_RE.test(line)) return true;
  if (BLOCKQUOTE_RE.test(line)) return true;
  if (TABLE_ROW_RE.test(line)) return true;
  if (HTML_BLOCK_RE.test(line)) return true;
  if (DEF_LINE_RE.test(trimmed)) return true;
  return false;
}

/**
 * Convert the lines of a paragraph or a list item as one run. Only the two spaces
 * that mark a hard break stay at the end of a line, and none after the last.
 */
function convertLines(
  lines: string[],
  firstLine: number,
  unmapped: UnmappedConstruct[],
): string {
  const text = lines
    .map((line) => line.trimEnd() + (/ {2}$/.test(line) ? "  " : ""))
    .join("\n")
    .trimEnd();
  return convertInline(text, firstLine, unmapped);
}
