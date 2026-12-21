import { z } from "zod";
import type { ConnectedProject } from "@galley/auth";
import { KeyedMutex } from "@galley/persistence";
import type { ToolSink } from "../catalog.js";
import { errorResult, jsonResult } from "../read-tools.js";
import { autoApply, type AutoApply } from "./auto-apply.js";
import type { ProjectRunner } from "./room.js";

// MCP handlers are built per request. Serialize retries across requests from
// before joining the room through confirmation on a fresh replica.
const initializing = new KeyedMutex();
const starter = "= Untitled\n\nStart writing…\n";

export function registerCreation(
  server: ToolSink,
  create: (name: string) => Promise<string>,
  auto: AutoApply,
  list: () => Promise<ConnectedProject[]>,
  withProject: ProjectRunner,
) {
  server.registerTool(
    "create_project",
    {
      title: "Create a connected project",
      description:
        "Create a new server project in Auto mode with /main.typ. Use its projectId directly without open_project. After interruption check list_projects and retry with resumeProjectId to avoid duplicates.",
      inputSchema: {
        name: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .regex(/^[^\u0000-\u001f\u007f]+$/),
        resumeProjectId: z
          .string()
          .regex(/^proj-[0-9a-f-]{36}$/)
          .optional(),
      },
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ name, resumeProjectId }) => {
      let id = resumeProjectId;
      try {
        const projectId = resumeProjectId ?? (await create(name));
        id = projectId;
        return await initializing.run(projectId, async () => {
          const lookup = async () =>
            (await list()).find(
              (p) =>
                p.projectId === projectId &&
                p.createdByTokenId === auto.tokenId &&
                p.name === name &&
                p.reviewMode === "auto",
            );
          const grant = await lookup();
          if (!grant)
            return errorResult(
              "No matching Auto project created by this token. Check list_projects.",
            );
          const room = grant.roomId;
          const outcome = await withProject(room, async (project) => {
            // A retry after a lost response must never replace existing content.
            if (!project.projectMetadata().empty) return null;
            return autoApply(
              auto,
              room,
              project,
              {
                request: "Initialize new project",
                files: ["/main.typ"],
                ops: 1,
                bytes: new TextEncoder().encode(starter).length,
                apply: (current) => {
                  if (!current.projectMetadata().empty)
                    return { ok: false, why: "Project changed" };
                  current.create("/main.typ", starter, {
                    kind: "agent",
                    runId: "connector",
                  });
                  return { ok: true };
                },
              },
              async () => ((await lookup())?.roomId === room ? true : null),
              project.revision(),
            );
          });
          if (outcome && outcome.kind !== "applied")
            throw new Error("Initialization stopped");
          let mainFile: string | null = null;
          try {
            mainFile = await withProject(
              room,
              (p) => p.projectMetadata().mainPath,
            );
          } finally {
            await outcome?.finish(mainFile ? "applied" : "unconfirmed");
          }
          if (!mainFile || !(await auto.stillAuthorized()) || !(await lookup()))
            throw new Error("Initialization unconfirmed");
          return jsonResult({
            status: "created",
            projectId,
            name,
            reviewMode: "auto",
            mainFile,
            projectPath: "/p/" + projectId,
            nextAction: "read_file",
          });
        });
      } catch {
        return errorResult(
          id
            ? "Initialization not confirmed. Retry create_project with the same name and resumeProjectId " +
                id +
                "."
            : "Creation not confirmed. Check list_projects before retrying, then check token permissions and project limits.",
        );
      }
    },
  );
}
