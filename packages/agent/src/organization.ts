import {
  isReservedProjectPath,
  isSafeProjectPath,
  type ProjectFile,
  type ProjectInput,
} from "@galley/shared";
import { stripTypstComments } from "./typst-comments.js";

/** Only structural choices cross the model boundary. The source always comes
 * from the snapshot, including the contents of every new file. */
export interface OrganizationSuggestion {
  moves: { from: string; to: string }[];
  sections: { from: string; heading: string; to: string }[];
}

export function organizationHeadingRows(source: string) {
  const masked = stripTypstComments(source, true);
  const rows: { heading: string; start: number }[] = [];
  let depth = 0;
  let math = false;
  for (const token of masked.matchAll(/\\.|[\[\]{}()$]|^=(?=[ \t])/gm)) {
    const char = token[0];
    if (char === "$") math = !math;
    else if (!math && /^[\[({]$/.test(char)) depth++;
    else if (!math && /^[\])}]$/.test(char)) depth = Math.max(0, depth - 1);
    else if (!math && !depth && char === "=") {
      const start = token.index!;
      const end = source.indexOf("\n", start);
      const heading = source
        .slice(start, end < 0 ? undefined : end)
        .replace(/\r$/, "");
      if (heading.slice(1).trim()) rows.push({ heading, start });
    }
  }
  return rows;
}

/** Repeated names cannot be addressed unambiguously by a suggestion. */
export function organizationHeadings(
  source: string,
  minimumLines = 1,
): string[] {
  const rows = organizationHeadingRows(source);
  const names = new Map<string, number>();
  for (const { heading } of rows)
    names.set(heading, (names.get(heading) ?? 0) + 1);
  return rows
    .filter(({ heading, start }, index) => {
      if (names.get(heading) !== 1) return false;
      if (minimumLines <= 1) return true;
      const section = source.slice(start, rows[index + 1]?.start).trimEnd();
      return section.split("\n", minimumLines).length >= minimumLines;
    })
    .map((row) => row.heading);
}

export function resolvePath(caller: string, value: string) {
  const parts = value.startsWith("/") ? [] : caller.split("/").slice(1, -1);
  for (const part of value.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return null;
    } else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}

export function relativePath(caller: string, target: string) {
  const dir = caller.split("/").slice(1, -1);
  const parts = target.slice(1).split("/");
  let common = 0;
  while (
    common < dir.length &&
    common < parts.length - 1 &&
    dir[common] === parts[common]
  )
    common++;
  return "../".repeat(dir.length - common) + parts.slice(common).join("/");
}

// Match calls only in code (including nested calls like #figure(image(...))).
// Preserve prose, comments, raw examples, package imports and unrelated strings.
function* pathCalls(source: string) {
  const masked = stripTypstComments(source, true);
  const stack: boolean[] = [];
  let code = false;
  for (const token of masked.matchAll(/\\.|#[\w.-]*|[\w.-]+|[(){}\[\];\n]/g)) {
    const raw = token[0];
    const start = token.index!;
    const end = start + raw.length;
    if (raw === "(" || raw === "{" || raw === "[") {
      stack.push(code);
      code =
        raw !== "[" &&
        (code ||
          /#[\w.-]*$/.test(masked.slice(Math.max(start - 100, 0), start)));
    } else if (raw === ")" || raw === "}" || raw === "]") {
      code = stack.pop() ?? false;
    } else if (raw === "\n" || raw === ";") {
      if (!stack.length) code = false;
    } else if (/^#(let|if|for|while|context|show|set|return)$/.test(raw)) {
      code = true;
    } else if (code || raw.startsWith("#")) {
      const kind = raw.replace(/^#/, "");
      if (kind === "include" || kind === "import") yield { kind, next: end };
      else if (
        /^(image|bibliography|read|csv|json|yaml|toml|xml|cbor)$/.test(kind)
      ) {
        const open = /\s*\(/y;
        open.lastIndex = end;
        if (open.test(masked)) yield { kind, next: open.lastIndex };
      }
    }
  }
}

/** The only source spans organization can rewrite: quoted path literals.
 * Keep the original spelling (e.g. "./x.typ") for exact reversal. */
export function* organizationReferenceRepairs(
  source: string,
  before: string,
  after: string,
  moves: Map<string, string>,
) {
  for (const { kind, next } of pathCalls(source)) {
    const literal = /\s*"([^"\\\r\n]+)"/y;
    literal.lastIndex = next;
    const value = literal.exec(source)?.[1];
    const end = literal.lastIndex;
    const tail = source.slice(end);
    const statement = kind === "include" || kind === "import";
    if (
      !value ||
      (statement ? /^[ \t]*\+/.test(tail) : !/^\s*[,)]/.test(tail))
    ) {
      throw Error(
        `Cannot safely update a computed or escaped ${kind} path in ${before}.`,
      );
    }
    if (statement && value.startsWith("@")) continue;
    const old = resolvePath(before, value);
    if (!old) throw Error("A reference points outside the project.");
    const target = moves.get(old) ?? old;
    if (resolvePath(after, value) === target) continue;
    const path = value.startsWith("/") ? target : relativePath(after, target);
    let alias = "";
    // A bare #import binds the old filename as a module identifier.
    if (kind === "import" && !/^[ \t]*(?:as\b|:)/.test(tail)) {
      const stem = (p: string) =>
        p.slice(p.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
      const name = stem(old);
      if (name !== stem(target)) {
        if (!/^[\p{L}_][\p{L}\p{N}_-]*$/u.test(name))
          throw Error(`Cannot preserve the module name of ${old}.`);
        alias = " as " + name;
      }
    }
    yield { start: end - value.length - 2, value, path, alias };
  }
}

function repair(
  source: string,
  before: string,
  after: string,
  moves: Map<string, string>,
) {
  let result = "";
  let cursor = 0;
  for (const { start, value, path, alias } of organizationReferenceRepairs(
    source,
    before,
    after,
    moves,
  )) {
    result += source.slice(cursor, start) + JSON.stringify(path) + alias;
    cursor = start + value.length + 2;
  }
  return result + source.slice(cursor);
}

export function isOrganizationDestination(to: string): boolean {
  return !(
    typeof to !== "string" ||
    to.length > 300 ||
    !isSafeProjectPath(to) ||
    to
      .split("/")
      .slice(1)
      .some(
        (part) =>
          !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) ||
          /[ .]$/.test(part),
      )
  );
}

/** Validate structural choices without constructing any file contents. */
export function organizationPaths(
  input: ProjectInput,
  suggestion: OrganizationSuggestion,
) {
  const paths = new Set<string>();
  const folders = new Set<string>();
  function claim(path: string) {
    const key = path.normalize().toLowerCase();
    const parts = key.split("/");
    for (let i = 2; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (paths.has(folder))
        throw Error(`A file blocks the folder for ${path}.`);
      folders.add(folder);
    }
    if (paths.has(key) || folders.has(key))
      throw Error(`Path already in use: ${path}.`);
    paths.add(key);
  }
  const sources = new Set<string>();
  for (const { path } of [...input.files, ...(input.binaryFiles ?? [])]) {
    if (isReservedProjectPath(path)) continue;
    if (!isSafeProjectPath(path))
      throw Error("The project contains an unsafe path.");
    claim(path);
    sources.add(path);
  }
  const typst = new Set(
    input.files.filter((f) => /\.typ$/i.test(f.path)).map((f) => f.path),
  );
  if (!sources.has(input.main) || !typst.has(input.main))
    throw Error("Choose a valid Typst main file before organizing.");

  const moves = new Map<string, string>();
  const sections = new Map<string, Map<string, string>>();
  for (const { from, to } of [...suggestion.moves, ...suggestion.sections]) {
    if (!sources.has(from)) throw Error(`Unknown source file: ${from}.`);
    if (!isOrganizationDestination(to))
      throw Error(
        "Choose safe, absolute destinations outside reserved folders.",
      );
    claim(to);
  }
  for (const { from, to } of suggestion.moves) {
    if (from === input.main) throw Error("The main file cannot be moved.");
    if (moves.has(from)) throw Error(`Repeated move for ${from}.`);
    const extension = (path: string) =>
      path.match(/\.[^./]+$/)?.[0].toLowerCase();
    if (extension(from) !== extension(to))
      throw Error("Keep the original file extension.");
    moves.set(from, to);
  }
  for (const { from, heading, to } of suggestion.sections) {
    if (!typst.has(from) || !/\.typ$/i.test(to))
      throw Error("Sections need Typst files.");
    const selected = sections.get(from) ?? new Map<string, string>();
    if (selected.has(heading)) throw Error("A section was selected twice.");
    selected.set(heading, to);
    sections.set(from, selected);
  }

  return { moves, sections, typst };
}

/** Build an isolated compiler input. Keep original files in order so the caller
 * can associate moves with stable text and binary identities. No path is reused,
 * even when a different move would appear to vacate it. */
export function organizeProject(
  input: ProjectInput,
  suggestion: OrganizationSuggestion,
): ProjectInput {
  const { moves, sections, typst } = organizationPaths(input, suggestion);
  const created: ProjectFile[] = [];
  const files = input.files.map(({ path, text }) => {
    const dest = moves.get(path) ?? path;
    const selected = sections.get(path);
    if (
      !typst.has(path) ||
      isReservedProjectPath(path) ||
      (!moves.size && !selected)
    )
      return { path: dest, text };
    const rows = selected ? organizationHeadingRows(text) : [];
    let body = "";
    let cursor = 0;
    const found = new Set<string>();
    for (const [i, { heading, start }] of rows.entries()) {
      const target = selected?.get(heading);
      if (!target) continue;
      if (found.has(heading)) throw Error(`Ambiguous heading in ${path}.`);
      found.add(heading);
      const end = rows[i + 1]?.start ?? text.length;
      const section = text.slice(start, end);
      created.push({
        path: target,
        text: repair(section, path, target, moves),
      });
      body += repair(text.slice(cursor, start), path, dest, moves);
      body += "#include " + JSON.stringify(relativePath(dest, target));
      body += section.match(/\r?\n$/)?.[0] ?? "";
      cursor = end;
    }
    if (selected && found.size !== selected.size)
      throw Error(`A requested top-level heading was not found in ${path}.`);
    return {
      path: dest,
      text: body + repair(text.slice(cursor), path, dest, moves),
    };
  });
  const result: ProjectInput = {
    kind: "project",
    main: input.main,
    files: [...files, ...created],
  };
  if (input.binaryFiles)
    result.binaryFiles = input.binaryFiles.map(({ path, bytes }) => ({
      path: moves.get(path) ?? path,
      bytes,
    }));
  return result;
}
