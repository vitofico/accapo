import {
  isReservedProjectPath,
  isSafeProjectPath,
  type Author,
} from "@galley/shared";
import type { CollabProject } from "@galley/collab";

export type SourceFile = { fileId: string; path: string; text: string };
export type FileMove = { fileId: string; newPath: string };
type Reference = {
  kind: string;
  path: string | null;
  from: number;
  to: number;
  absolute: boolean;
};

// A small scanner for conservative source actions. Leave computed paths and
// escaped strings to the writer. Never search comments, quoted prose or raw blocks.
export function maskMarkup(text: string, keepStrings = false) {
  let out = "",
    start = 0,
    i = 0,
    unclosed = false;
  while (i < text.length) {
    const begin = i;
    const c = text[i]!;
    if (text.startsWith("//", i)) {
      i = text.indexOf("\n", i);
      if (i < 0) {
        i = text.length;
        unclosed = true;
      }
    } else if (text.startsWith("/*", i)) {
      i += 2;
      let depth = 1;
      while (i < text.length && depth) {
        if (text.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (text.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else i++;
      }
      unclosed = !!depth;
    } else if (c.charCodeAt(0) === 96) {
      while (text[i] === c) i++;
      const end = text.indexOf(text.slice(begin, i), i);
      unclosed = end < 0;
      i = end < 0 ? text.length : end + i - begin;
    } else if (c === '"') {
      i++;
      unclosed = true;
      while (i < text.length) {
        if (text[i] === "\\") i += 2;
        else if (text[i++] === '"') {
          unclosed = false;
          break;
        }
      }
      if (keepStrings) continue;
    } else if (c === "\\") i += 2;
    else {
      i++;
      continue;
    }
    out +=
      text.slice(start, begin) + text.slice(begin, i).replace(/[^\n]/g, " ");
    start = i;
  }
  return { text: out + text.slice(start), unclosed };
}
export function absolutePath(file: string, path: string) {
  const parts = path.startsWith("/") ? [] : file.split("/").slice(1, -1);
  for (const name of path.split("/")) {
    if (name === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (name && name !== ".") parts.push(name);
  }
  return "/" + parts.join("/");
}
function relativePath(file: string, path: string) {
  const a = file.split("/").slice(1, -1),
    b = path.slice(1).split("/");
  while (a.length && a[0] === b[0]) {
    a.shift();
    b.shift();
  }
  return "../".repeat(a.length) + b.join("/");
}
// Track code calls and content blocks separately. A sentence such as
// 'Please include "draft.typ"' is markup, even inside #block[...].
export function* pathCalls(masked: string) {
  let code = false;
  const stack: boolean[] = [];
  for (const token of masked.matchAll(/#[\w.-]*|[\w.-]+|[(){}\[\]]/g)) {
    const raw = token[0],
      end = token.index! + raw.length;
    if (raw === "(" || raw === "[" || raw === "{") {
      stack.push(code);
      code =
        raw !== "[" &&
        (code ||
          /#(?:[\w.-]+)?$/.test(
            masked.slice(Math.max(0, token.index! - 96), token.index!),
          ));
    } else if (raw === ")" || raw === "]" || raw === "}")
      code = stack.pop() ?? false;
    else if (code || raw.startsWith("#")) {
      const kind = raw.replace(/^#/, "");
      if (kind === "include" || kind === "import") yield { kind, next: end };
      if (kind === "image" || kind === "bibliography") {
        const open = /\s*\(/y;
        open.lastIndex = end;
        if (open.test(masked)) yield { kind, next: open.lastIndex };
      }
    }
  }
}

export function literalReferences(file: SourceFile) {
  const result: Reference[] = [];
  const masked = maskMarkup(file.text).text;
  for (const { kind, next } of pathCalls(masked)) {
    const literal = /\s*"([^"\\\n]*)"/y;
    literal.lastIndex = next;
    const arg = literal.exec(file.text);
    if (arg?.[1]?.startsWith("@")) continue;
    const to = arg ? literal.lastIndex - 1 : next;
    const from = arg ? to - arg[1]!.length : next;
    const trail = arg
      ? file.text.slice(to + 1).match(/^[ \t]*(.)/)?.[1]
      : undefined;
    const simple =
      !!arg &&
      (kind === "include" || kind === "import"
        ? trail !== "+"
        : trail === "," || trail === ")");
    result.push({
      kind,
      path: simple ? absolutePath(file.path, arg![1]!) : null,
      from,
      to,
      absolute: arg?.[1]?.startsWith("/") ?? false,
    });
  }
  return result;
}
export function linkedLibrary(files: SourceFile[], main: string | null) {
  const pending = files.filter((f) => f.fileId === main);
  const seen = new Set<string>(),
    paths = new Set<string>();
  let dynamic = false;
  while (pending.length) {
    const f = pending.pop()!;
    if (seen.has(f.fileId)) continue;
    seen.add(f.fileId);
    for (const ref of literalReferences(f)) {
      if (ref.kind === "bibliography") {
        if (ref.path) paths.add(ref.path);
        else dynamic = true;
      } else if (ref.kind === "include" || ref.kind === "import") {
        if (!ref.path) {
          dynamic = true;
          continue;
        }
        pending.push(...files.filter((file) => file.path === ref.path));
      }
    }
  }
  return { paths: [...paths], dynamic };
}

export function planMoves(project: CollabProject, requested: FileMove[]) {
  const snapshot = project.snapshot();
  const files = snapshot.files.filter((f) => !f.deleted);
  const leaves = [
    ...files.map((f) => ({ ...f, binary: false })),
    ...(snapshot.binaryFiles ?? [])
      .filter((f) => !f.deleted)
      .map((f) => ({ ...f, binary: true })),
  ];
  const moves = requested.map(({ fileId, newPath }) => {
    const f = leaves.find((l) => l.fileId === fileId);
    const path = newPath.startsWith("/") ? newPath : "/" + newPath;
    if (!f || !isSafeProjectPath(path) || isReservedProjectPath(path))
      throw Error("Choose a valid, non-reserved project path.");
    return { fileId, newPath: path, binary: f.binary, oldPath: f.path };
  });
  const targets = new Set(
    leaves
      .filter((l) => !moves.some((m) => m.fileId === l.fileId))
      .map((l) => l.path),
  );
  for (const m of moves) {
    if (targets.has(m.newPath))
      throw Error(
        "Another file already uses " + m.newPath + ". Choose a different path.",
      );
    targets.add(m.newPath);
  }
  const changes: {
    fileId: string;
    path: string;
    from: number;
    to: number;
    before: string;
    after: string;
  }[] = [];
  const manual = new Set<string>();
  for (const f of files.filter((f) => /\.typ$/i.test(f.path))) {
    const caller = moves.find((m) => m.fileId === f.fileId)?.newPath ?? f.path;
    for (const ref of literalReferences(f)) {
      if (!ref.path) {
        manual.add(f.path);
        continue;
      }
      const path =
        moves.find((m) => m.oldPath === ref.path)?.newPath ?? ref.path;
      if (path === ref.path && caller === f.path) continue;
      if (leaves.filter((l) => l.path === ref.path).length !== 1) {
        manual.add(f.path);
        continue;
      }
      const before = f.text.slice(ref.from, ref.to);
      const after = ref.absolute ? path : relativePath(caller, path);
      if (before !== after)
        changes.push({
          fileId: f.fileId,
          path: f.path,
          from: ref.from,
          to: ref.to,
          before,
          after: JSON.stringify(after).slice(1, -1),
        });
    }
  }
  return { moves, changes, manual: [...manual] };
}
export type MovePlan = ReturnType<typeof planMoves>;
export function commitMoves(
  project: CollabProject,
  plan: MovePlan,
  rewrite: boolean,
  author: Author,
) {
  const fresh = planMoves(project, plan.moves);
  if (JSON.stringify(fresh) !== JSON.stringify(plan))
    throw Error("The paths or links changed. Review the move again.");
  project.doc.transact(() => {
    for (const m of plan.moves) {
      if (m.binary) project.renameBinary(m.fileId, m.newPath, author);
      else project.rename(m.fileId, m.newPath, author);
    }
    if (rewrite)
      for (const c of [...plan.changes].reverse()) {
        project.transactFile(
          c.fileId,
          (t) => {
            t.delete(c.from, c.to - c.from);
            t.insert(c.from, c.after);
          },
          author,
        );
      }
  });
}
