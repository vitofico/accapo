import type { ToolSink } from "./catalog.js";
import { z } from "zod";
import { cursorParam, errorResult, type ToolResult } from "./read-tools.js";

const project = z
  .string()
  .min(1)
  .max(256)
  .describe("Project ID from list_projects.");
export const versionIdArg = z
  .string()
  .min(1)
  .max(256)
  .describe("Version ID from list_versions.");
const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

export function registerVersionReaders(
  server: ToolSink,
  mode: "paired" | "hosted",
  readers: {
    list(project: string, offset: number): Promise<ToolResult>;
    get(
      project: string,
      versionId: string,
      path: string | undefined,
      offset: number,
    ): Promise<ToolResult>;
  },
): void {
  server.registerTool(
    "list_versions",
    {
      title: "List project history",
      description:
        mode === "paired"
          ? "List named version metadata from the paired browser. Use get_version to inspect a version."
          : "List retained relay and pre-Auto checkpoints, newest first. Browser-only named versions are excluded.",
      annotations: readOnly,
      inputSchema: { project, cursor: cursorParam },
    },
    ({ project, cursor }) => readers.list(project, Number(cursor ?? 0)),
  );

  server.registerTool(
    "get_version",
    {
      title: "Inspect one version",
      description:
        "List text file paths and UTF-16 sizes, or supply path to read one file. No files are restored. " +
        (mode === "paired"
          ? "A file is read up to 24,000 UTF-16 units. Use cursor only for file listings. Requires browser file access for this project."
          : "A longer file comes in pages of 24,000 UTF-16 units: repeat the call with the same path and nextCursor, then join the pages."),
      annotations: readOnly,
      inputSchema: {
        project,
        versionId: versionIdArg,
        path: z.string().min(1).max(1024).optional(),
        cursor: cursorParam,
      },
    },
    ({ project, versionId, path, cursor }) => {
      if (mode === "paired" && path !== undefined && cursor !== undefined)
        return errorResult("get_version: supply path or cursor, never both.");
      return readers.get(project, versionId, path, Number(cursor ?? 0));
    },
  );
}

export const SAVE_ARTIFACT_MAX_PATH_CHARS = 4096;
const title = "Export the live project as a PDF";
export const exportDocumentDefinition = {
  paired: {
    title,
    description:
      "For the open project, delivery='artifact' (default) compiles in the browser and holds the verified " +
      "PDF locally. Use delivery='save' with that hash and an absolute, new .pdf destPath on this computer to save it once.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    },
    inputSchema: z.strictObject({
      project,
      delivery: z.enum(["artifact", "save"]).optional(),
      hash: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      destPath: z
        .string()
        .min(1)
        .max(SAVE_ARTIFACT_MAX_PATH_CHARS)
        .regex(/\.pdf$/i)
        .optional(),
    }),
  },
  hosted: {
    title,
    description:
      "Return the PDF as an embedded resource (up to 4 MiB), with SHA-256, byte size and MIME type. " +
      "Pending changes are excluded. No download link or file is retained.",
    annotations: readOnly,
    inputSchema: z.strictObject({
      project,
      delivery: z.literal("embedded").optional(),
    }),
  },
};
