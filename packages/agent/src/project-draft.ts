import type { CheckResult, EditBlock } from "@galley/shared";
import { applyEdits } from "./apply-edits.js";
import {
  formatFailuresForModel,
  sanitizeEcho,
  type ProjectToolsSeam,
} from "./tool-registry.js";

export interface AgentProjectOp {
  kind: "edit" | "create";
  path: string;
  baseText: string;
  proposedText: string;
  blocks: EditBlock[];
}
export interface ProjectDraftOptions {
  files: { path: string; text: string }[];
  activePath: string;
  allowedPaths: string[];
  check(files: { path: string; text: string }[]): Promise<CheckResult>;
}

/** What a new file may be called, in any script. An existing file keeps the name it has. */
const NEW_PATH_RE = /^(?:\/[\p{L}\p{M}\p{N}_ .()',&+-]+)+$/u;

/** Isolated text project. Only final net operations leave it for atomic review. */
export function createProjectDraft(options: ProjectDraftOptions) {
  const base = new Map(options.files.map((file) => [file.path, file.text]));
  let files = new Map(base);
  const allowed = new Set(options.allowedPaths);
  const rows = () => [...files].map(([path, text]) => ({ path, text }));
  const tools: ProjectToolsSeam = {
    listFiles: () =>
      [...files.keys()]
        .filter((path) => allowed.has(path))
        .map((path) => ({ path, fileId: path })),
    readFile: (path) => (allowed.has(path) ? (files.get(path) ?? null) : null),
    search: (query) => {
      const needle = query.trim().toLowerCase();
      if (!needle) return { files: [], totalMatches: 0 };
      const results = [...files]
        .filter(([path]) => allowed.has(path))
        .map(([path, text]) => ({
          path,
          matches: text
            .split("\n")
            .map((snippet, index) => ({ line: index + 1, snippet }))
            .filter((match) => match.snippet.toLowerCase().includes(needle))
            .slice(0, 10),
        }))
        .filter((file) => file.matches.length)
        .slice(0, 10);
      return {
        files: results,
        totalMatches: results.reduce(
          (count, file) => count + file.matches.length,
          0,
        ),
      };
    },
  };
  return {
    tools,
    async check(scratch: string) {
      files.set(options.activePath, scratch);
      return options.check(rows());
    },
    ops(): AgentProjectOp[] {
      return [...files]
        .filter(([path, text]) => base.get(path) !== text)
        .map(([path, text]) => ({
          kind: base.has(path) ? "edit" : "create",
          path,
          baseText: base.get(path) ?? "",
          proposedText: text,
          blocks: base.has(path)
            ? [{ search: base.get(path)!, replace: text }]
            : [],
        }));
    },
    async propose(
      args: unknown,
    ): Promise<
      | { ok: true; activeSource: string; check: CheckResult }
      | { ok: false; error: string }
    > {
      const ops = (args as { ops?: unknown } | null)?.ops;
      if (!Array.isArray(ops) || !ops.length || ops.length > 20)
        return { ok: false, error: "Provide 1–20 edit/create operations." };
      const staged = new Map(files);
      const created: string[] = [];
      const seen = new Set<string>();
      for (const raw of ops) {
        if (!raw || typeof raw !== "object")
          return { ok: false, error: "Invalid project operation." };
        const op = raw as {
          kind?: unknown;
          path?: unknown;
          text?: unknown;
          edits?: unknown;
        };
        const path = op.path;
        if (
          typeof path !== "string" ||
          path.length > 300 ||
          !(allowed.has(path) || NEW_PATH_RE.test(path)) ||
          path
            .split("/")
            .some(
              (part) => part === "." || part === ".." || part === ".galley",
            ) ||
          seen.has(path)
        )
          return {
            ok: false,
            error: "Use distinct, safe in-project paths outside /.galley.",
          };
        seen.add(path);
        if (op.kind === "create") {
          if (
            staged.has(path) ||
            typeof op.text !== "string" ||
            op.text.length > 100000
          )
            return {
              ok: false,
              error:
                "Create requires a new path and at most 100000 text characters.",
            };
          staged.set(path, op.text);
          created.push(path);
        } else if (op.kind === "edit") {
          if (
            !allowed.has(path) ||
            !staged.has(path) ||
            !Array.isArray(op.edits) ||
            !op.edits.length ||
            op.edits.length > 40 ||
            op.edits.some(
              (edit) =>
                !edit ||
                typeof edit.search !== "string" ||
                typeof edit.replace !== "string" ||
                edit.search.length + edit.replace.length > 100000,
            )
          )
            return {
              ok: false,
              error:
                "Edit requires an approved existing file and bounded search/replace blocks.",
            };
          const edits = op.edits as EditBlock[];
          const applied = applyEdits(staged.get(path)!, edits);
          if (!applied.ok)
            return {
              ok: false,
              error: `${sanitizeEcho(path, 300)}: ${formatFailuresForModel(applied.failures, edits)}`,
            };
          staged.set(path, applied.source);
        } else
          return {
            ok: false,
            error: "Only edit and create operations are supported.",
          };
      }
      if (
        [...staged].filter(([path, text]) => base.get(path) !== text).length >
        20
      )
        return {
          ok: false,
          error: "The final proposal may change at most 20 files.",
        };
      files = staged;
      for (const path of created) allowed.add(path);
      const check = await options.check(rows());
      return {
        ok: true,
        activeSource: files.get(options.activePath) ?? "",
        check,
      };
    },
  };
}
