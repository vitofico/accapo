import { z } from "zod";
import type { ToolSink } from "./catalog.js";
import { registerDocumentTools } from "./document-tools.js";
import { literalSearch, literalSearchTool } from "./literal-search.js";
import { registerSemanticSearch } from "./semantic-search.js";
import { registerScratchTools, type PreviewBinding } from "./scratch-tools.js";
import type { HostedCompileInput } from "./hosted/compile-assets.js";
import { READ_LIMITS } from "./surface.js";
import {
  compileDiagnostics,
  compileServiceResult,
  cursorParam,
  errorResult,
  listFilesResult,
  projectContextResult,
  proposalStatusResult,
  proposalStatusTool,
  readFileResult,
  withLiveness,
  type ToolResult,
} from "./read-tools.js";

export const projectParam = z
  .string()
  .min(1)
  .max(256)
  .describe("Project ID from list_projects.");
const annotations = { readOnlyHint: true, openWorldHint: false };
export const projectsSpec = {
  title: "List accessible projects",
  description:
    "Discover project IDs and the connection's capabilities. Browser library entries may require file access or open_project approval.",
  annotations,
  inputSchema: { cursor: cursorParam },
};
export interface ProjectBinding extends PreviewBinding {
  reviewMode?: string;
  prepareLive?: () => Promise<HostedCompileInput>;
}
type OnProject = (
  tool: string,
  project: string,
  run: (binding: ProjectBinding) => ToolResult | Promise<ToolResult>,
  fallback?: Record<string, unknown>,
) => Promise<ToolResult>;

async function compileLive(b: ProjectBinding) {
  const service = b.compileService;
  if (service) {
    if (!b.prepareLive) return compileServiceResult(b, service, "loopback");
    const prepared = await b.prepareLive();
    if (!prepared.ok) return withLiveness(b, { ...prepared, target: "live" });
    return compileServiceResult(b, service, "server", prepared.input);
  }
  try {
    const browser = await b.compileBrowser?.();
    if (!browser || "unavailable" in browser)
      return withLiveness(b, {
        status: "not_configured",
        message:
          "Compile service not configured. Start the kernel with --compile-url or open a paired browser.",
      });
    if ("error" in browser) return errorResult("compile: " + browser.error, browser.code);
    return withLiveness(b, {
      status: "ok",
      source: "browser",
      target: "live",
      ok: browser.ok,
      pageCount: browser.pageCount,
      ...compileDiagnostics(browser.diagnostics),
    });
  } catch (err) {
    return errorResult(
      "compile: " + (err instanceof Error ? err.message : String(err)),
    );
  }
}

export function registerProjectReads(
  server: ToolSink,
  onProject: OnProject,
  options: { compiler: boolean; browserBibliography?: boolean },
) {
  server.registerTool(
    "get_project",
    {
      title: "Inspect a project",
      description:
        "Read the current entrypoint, review mode and effective read limits without loading source files.",
      annotations,
      inputSchema: { project: projectParam },
    },
    ({ project }) =>
      onProject("get_project", project, (b) =>
        withLiveness(b, {
          projectId: project,
          mainFile: b.surface.mainPath,
          reviewMode:
            b.reviewMode ?? (b.surface.autoAcceptEligible ? "browser" : "ask"),
          readLimits: b.surface.readLimits,
        }),
      ),
  );
  server.registerTool(
    "list_files",
    {
      title: "List live project files",
      description:
        "List paths, sizes, duplicate flags and binary metadata. Sizes are UTF-8 bytes when sizeExact, otherwise lower bounds.",
      annotations,
      inputSchema: { project: projectParam, cursor: cursorParam },
    },
    ({ project, cursor }) =>
      onProject(
        "list_files",
        project,
        (b) => listFilesResult(b, Number(cursor ?? 0), b.surface.mainPath),
        cursor ? { offset: Number(cursor) } : {},
      ),
  );
  server.registerTool(
    "read_file",
    {
      title: "Read one project file",
      description:
        "Return complete text at an exact path, or binary metadata. Oversized files are refused.",
      annotations,
      inputSchema: {
        project: projectParam,
        path: z.string().min(1).max(READ_LIMITS.maxPathChars),
      },
    },
    ({ project, path }) =>
      onProject("read_file", project, (b) => readFileResult(b, path), { path }),
  );
  server.registerTool(
    "search_project",
    literalSearchTool,
    ({ project, query, cursor }) =>
      onProject(
        "search_project",
        project,
        (b) => literalSearch(b, query, cursor),
        cursor ? undefined : { query },
      ),
  );
  server.registerTool(
    "get_context",
    {
      title: "Retrieve relevant source passages",
      description:
        "Rank structural chunks with path, line and heading provenance. Follow cursors for more files. Budget counts excerpt characters.",
      annotations,
      inputSchema: {
        project: projectParam,
        cursor: cursorParam,
        query: z.string().min(1).max(READ_LIMITS.maxQueryChars),
        budget: z
          .number()
          .int()
          .min(READ_LIMITS.minContextChars)
          .max(READ_LIMITS.maxContextChars)
          .optional(),
      },
    },
    ({ project, query, budget, cursor }) =>
      onProject("get_context", project, (b) =>
        projectContextResult(b, query, budget, Number(cursor ?? 0)),
      ),
  );
  server.registerTool(
    "get_proposal",
    proposalStatusTool,
    ({ project, proposalId }) =>
      onProject("get_proposal", project, (b) =>
        proposalStatusResult(b, proposalId),
      ),
  );
  registerDocumentTools(server, onProject, {
    skipBibliography: !!options.browserBibliography,
  });
  registerSemanticSearch(server, onProject);
  if (options.compiler) {
    registerScratchTools(server, onProject);
    server.registerTool(
      "compile",
      {
        title: "Compile the live project",
        description:
          "Return diagnostics and page count. Use preview_changes to check unpublished or pending edits.",
        annotations,
        inputSchema: { project: projectParam },
      },
      ({ project }) => onProject("compile", project, compileLive),
    );
  }
}
