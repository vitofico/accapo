import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { jsonResult } from "./read-tools.js";

export const CONTRACT_VERSION = 2;
export const SERVER_VERSION = "2.0.0";
export type ToolSink = Pick<McpServer, "registerTool">;
export type Mode = "room" | "paired" | "hosted" | "unconfigured";
export type Capabilities = {
  mode: Mode;
  projectCreation?: "auto";
  compile: "browser" | "server" | "loopback" | "unavailable";
  binaryUpload: "available" | "requires_channel" | "unavailable";
  historySourcesConfigured: string[];
  pdfExport: "requires_channel" | "embedded_resource" | "unavailable";
  imports: "manual_review" | "unavailable";
  readLimits?: object;
};

// Roles are fixed at connection setup. Runtime grants are checked again by the adapter.
export const catalog = {
  get_capabilities: "always",
  list_projects: "project",
  get_project: "project",
  list_files: "project",
  read_file: "project",
  search_project: "project",
  get_context: "project",
  semantic_search: "project",
  check_document: "project",
  list_bibliography: "project",
  preview_changes: "compiler",
  propose_changes: "project",
  get_proposal: "project",
  compile: "compiler",
  export_document: "pdf",
  list_versions: "history",
  get_version: "history",
  request_restore: "paired",
  import_files: "project",
  create_project: "create",
  open_project: "paired",
} as const;

export function enabledTools(caps: Capabilities) {
  return Object.entries(catalog)
    .filter(([, role]) => {
      switch (role) {
        case "always":
          return true;
        case "project":
          return caps.mode !== "unconfigured";
        case "create":
          return caps.mode === "paired" || (caps.mode === "hosted" && caps.projectCreation === "auto");
        case "paired":
          return caps.mode === "paired";
        case "history":
          return caps.historySourcesConfigured.length > 0;
        case "pdf":
          return caps.pdfExport !== "unavailable";
        case "compiler":
          return caps.compile !== "unavailable";
      }
    })
    .map(([name]) => name)
    .sort();
}

const completed = new Set([
  "ok",
  "checked",
  "opened",
  "created",
  "exported",
  "saved",
  "restore_proposed",
  "no_changes",
  "applied",
  "pending_review",
  "pending_review_unwatched",
  "accepted",
  "pending",
  "rejected",
  "unknown",
]);
const retryable = new Set([
  "open_in_progress",
  "compile_unavailable",
  "export_unavailable",
  "stale_export",
  "project_not_ready",
  "compile_pending",
  "approval_timeout",
  "approval_busy",
  "browser_unavailable",
  "relay_unreachable",
]);

function recoveryHint(code: string, proposalId: unknown) {
  switch (code) {
    case "browser_update_required":
      return "Update Accapo or call open_project before reading the file.";
    case "consent_required":
      return "Ask the user to grant file access for this project.";
    case "project_unavailable":
      return "Call list_projects to select an accessible project.";
    case "unconfirmed":
      return proposalId
        ? "Check get_proposal before retrying."
        : "Check the document and History before retrying.";
    case "no_project_attached":
      return "Call open_project first.";
    case "stale_preview":
      return "Read the latest source and preview the changes again.";
    case "too_large":
      return "Reduce the request or output size before retrying.";
    case "compile_unavailable":
      return "Retry once. If it fails again, ask the user to check that the compiler is running.";
    case "compile_pending":
      return "Wait a few seconds for the preview to finish, then retry.";
    case "approval_timeout":
      return "Tell the user a dialog in Accapo needs their approval, then retry.";
    case "approval_busy":
      return "Ask the user to answer the dialog already open in Accapo, then retry.";
    case "approval_denied":
      return "The user declined. Ask them before you request access again.";
    case "browser_unavailable":
      return "Ask the user to open Accapo with Agent Access enabled, then retry.";
    case "relay_unreachable":
      return "Ask the user to check that the sync relay is running and matches --sync, then retry.";
    default:
      return retryable.has(code)
        ? "Retry after the project settles."
        : "Check the inputs and project access before retrying.";
  }
}

/** Only trusted result builders supply structuredContent. File text can itself look like a response. */
export function envelope(result: CallToolResult): CallToolResult {
  const first = result.content[0];
  const text =
    !result.structuredContent && first?.type === "text" ? first.text : "";
  const rawError = result.isError && !result.structuredContent;
  const data: Record<string, unknown> = {
    ...(result.structuredContent ?? (rawError ? {} : { text })),
  };
  const { nextCursor, truncated, warnings } = data;
  delete data.nextCursor;
  delete data.truncated;
  delete data.warnings;
  const status = typeof data.status === "string" ? data.status : undefined;
  const failed = !!result.isError || (!!status && !completed.has(status));
  const code =
    status ??
    (typeof result._meta?.code === "string"
      ? result._meta.code
      : "operation_failed");
  const message = rawError
    ? text
    : typeof data.message === "string"
      ? data.message
      : code.replaceAll("_", " ");
  const recovery =
    typeof data.nextAction === "string"
      ? data.nextAction
      : recoveryHint(code, data.proposalId);
  const payload = {
    ok: !failed,
    data,
    meta: {
      contractVersion: CONTRACT_VERSION,
      nextCursor: nextCursor ?? null,
      truncated:
        truncated === true ||
        !!nextCursor ||
        data.moreMatchesInWindow === true ||
        data.warningsTruncated === true ||
        (Array.isArray(data.files) &&
          data.files.some((file) => file?.truncated === true)) ||
        data.filesTruncated === true ||
        data.scanTruncated === true ||
        data.chunksTruncated === true ||
        data.selectionTruncated === true,
    },
    warnings: Array.isArray(warnings) ? warnings : [],
    ...(failed
      ? { error: { code, message, retryable: retryable.has(code), recovery } }
      : {}),
  };
  return {
    ...(failed ? { isError: true } : {}),
    content: [
      { type: "text", text: JSON.stringify(payload) },
      ...result.content.slice(1),
    ],
  };
}

/** All a log line may say about an error: its message can hold room ids, paths or text. */
export function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

export function createCatalog(
  server: McpServer,
  capabilities: Capabilities,
  live?: () => object,
): ToolSink {
  const tools = enabledTools(capabilities);
  const sink: ToolSink = {
    registerTool(name, config, handler) {
      if (!tools.includes(name))
        throw new Error("Unconfigured MCP tool: " + name);
      const wrapped = async (...args: Parameters<typeof handler>) => {
        try {
          return envelope(await Reflect.apply(handler, undefined, args));
        } catch (error) {
          console.error(`galley mcp: ${name} failed unexpectedly (${errorClass(error)})`);
          return envelope({
            isError: true,
            content: [
              {
                type: "text",
                text: "The operation failed. Check project availability and permissions.",
              },
            ],
          });
        }
      };
      // The SDK callback is conditional on the supplied Zod shape. Forward the same tuple.
      return server.registerTool(name, config, wrapped as typeof handler);
    },
  };
  sink.registerTool(
    "get_capabilities",
    {
      title: "Inspect this connection",
      description:
        "Returns contract version, enabled tools, limits and connection health without opening a project.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: { echo: z.string().max(256).optional() },
    },
    ({ echo }) =>
      jsonResult({
        ...capabilities,
        contractVersion: CONTRACT_VERSION,
        version: SERVER_VERSION,
        tools,
        ...live?.(),
        echo,
      }),
  );
  return sink;
}
