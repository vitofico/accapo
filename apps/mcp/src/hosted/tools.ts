import { registerCreation } from "./create-project.js";
import { createCatalog, CONTRACT_VERSION, type Capabilities } from "../catalog.js";
import { projectParam, projectsSpec, registerProjectReads } from "../project-tools.js";
import { registerHostedHistory, type HostedHistory } from "./history.js";
import { registerHostedExport } from "./export.js";
import { importFilesTool, prepareImport } from "../import-files.js";
import { prepareProposal, proposalSpec, textOperation } from "../proposal-tools.js";
/**
 * The hosted connector's tool list, read side (ADR-0033 §5). The endpoint
 * keeps no session, so there is no "attached project": every tool names its
 * project, and `list_projects` says which exist. Results are built by the same
 * functions as the local bridge's (read-tools.ts), so a read answers
 * identically over either connection.
 *
 * WRITES DEPEND ON THE PROJECT'S REVIEW MODE. In Ask mode `propose_changes` and
 * `propose_changes` publish a pending record into the project's room, exactly
 * what the local bridge publishes, and stop: the document changes only when
 * its owner accepts the proposal in Galley. In Auto mode the same call applies
 * the change on the server under the safeguards in auto-apply.ts, when the
 * deployment is set up for it; otherwise it is reviewed like any other.
 */
import { resolveHostedCompileInput, type HostedAssetReader } from "./compile-assets.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ConnectedProject } from "@galley/auth";
import {
  getFileProposal,
  getPendingFileProposals,
  getPendingProposals,
  getProposal,
  publishFileProposal,
  publishProposal,
  type CollabProject,
  type FileProposalOp,
} from "@galley/collab";
import type { Author } from "@galley/shared";
import type { CompileService } from "../compile-client.js";
import {
  errorResult,
  jsonResult,
  type ReadBinding,
  type ToolResult,
} from "../read-tools.js";
import { buildTextOp, claimPath } from "../propose-build.js";
import { createToolSurface, READ_LIMITS } from "../surface.js";
import {
  autoApply,
  fileSetChange,
  singleFileChange,
  type AutoApply,
  type AutoChange,
  type AutoOutcome,
} from "./auto-apply.js";
import { ProjectUnavailableError, type ProjectRunner } from "./room.js";

/** The connector as an author: an agent that is not the local bridge. */
export const CONNECTOR_AUTHOR: Author = { kind: "agent", runId: "connector" };

export interface HostedToolDeps {
  createProject?: (name: string) => Promise<string>;
  history?: HostedHistory;
  stillAuthorized?: () => Promise<boolean>;
  /** The caller's connected projects, read fresh on every call. */
  listProjects: () => Promise<ConnectedProject[]>;
  withProject: ProjectRunner;
  /** Absent → `compile` reports `not_configured`. */
  compileService?: CompileService;
  readAsset?: HostedAssetReader;
  /** Absent → this server never applies a change itself; Auto is reviewed like Ask. */
  auto?: AutoApply;
}

/**
 * Proposals waiting for review, per project, before the connector refuses to
 * add more. Each one is stored in the document until its owner answers it, so
 * a client that keeps proposing with nobody reviewing must be stopped.
 */
export const MAX_PENDING_PROPOSALS = 20;

/** How often, and how far apart, a publish is looked for on the relay. */
const DELIVERY_CHECKS = 3;
const DELIVERY_CHECK_GAP_MS = 150;

export function registerHostedTools(
  sdk: McpServer,
  deps: HostedToolDeps,
): void {
  const { maxFileBytes, maxListEntries, defaultContextChars } = READ_LIMITS;
  const create = deps.createProject;
  const authorized = deps.stillAuthorized;
  const capabilities:Capabilities = {
    ...(create && authorized && deps.auto ? { projectCreation: "auto" as const } : {}),
    mode:"hosted", compile:deps.compileService?"server":"unavailable", binaryUpload:"unavailable",
    historySourcesConfigured:deps.stillAuthorized ? Object.keys(deps.history ?? {}) : [],
    pdfExport:deps.compileService?.export && deps.stillAuthorized ? "embedded_resource" : "unavailable",
    imports:"manual_review",readLimits:{maxFileBytes,maxListEntries,defaultContextChars},
  };
  const server=createCatalog(sdk,capabilities);
  if (create && authorized && deps.auto) {
    registerCreation(server, create, deps.auto, deps.listProjects, deps.withProject);
  }
  /**
   * Run one read against a named project. Every refusal is a one-line result
   * that echoes nothing the caller sent and nothing about the room.
   */
  const onProject = async (
    tool: string,
    projectId: string,
    run: (
      binding: ReadBinding,
      project: CollabProject,
      grant: ConnectedProject,
    ) => ToolResult | Promise<ToolResult>,
  ): Promise<ToolResult> => {
    // Read the grant on every call: disconnecting a project takes effect on
    // the next one, with nothing to invalidate.
    const grant = (await deps.listProjects()).find(
      (p) => p.projectId === projectId,
    );
    if (grant === undefined)
      return errorResult(
        `${tool}: no connected project has that id. Call list_projects to see the ones this token can reach.`, "project_unavailable",
      );
    try {
      return await deps.withProject(grant.roomId, (project) => {
        const { empty, mainPath } = project.projectMetadata();
        if (empty)
          return errorResult(
            `${tool}: the server has no copy of this project yet. It fills the next time the project is opened in Galley; open it once and try again.`, "project_not_ready",
          );
        return run(
          { surface: createToolSurface(project, mainPath ?? "/main.typ", CONNECTOR_AUTHOR) },
          project,
          grant,
        );
      });
    } catch (err) {
      if (err instanceof ProjectUnavailableError)
        return errorResult(
          `${tool}: the project could not be reached on the server. Try again in a moment.`, "project_not_ready",
        );
      throw err;
    }
  };

  server.registerTool(
    "list_projects", projectsSpec,
    async ({ cursor }) => {
      const projects = await deps.listProjects();
      const offset = Number(cursor ?? 0);
      const end = offset + 200;
      return jsonResult({
        capabilities: {...capabilities, contractVersion:CONTRACT_VERSION},
        truncated: projects.length > end,
        ...(projects.length > end ? { nextCursor: String(end) } : {}),
        projects: projects.slice(offset, end).map((p) => ({
          projectId: p.projectId,
          ...(p.name !== undefined ? { name: p.name } : {}),
          reviewMode: p.reviewMode,
        })),
      });
    },
  );

  if (capabilities.historySourcesConfigured.length) registerHostedHistory(server, deps);
  if (capabilities.pdfExport !== "unavailable") registerHostedExport(server, deps);
  registerProjectReads(server,(tool,id,run)=>onProject(tool,id,(binding,replica,grant)=>run({
    ...binding,reviewMode:grant.reviewMode,
    ...(deps.compileService && {compileService: deps.compileService}),
    hosted:{roomId:grant.roomId,...(deps.readAsset && {readAsset:deps.readAsset})},
    prepareLive:()=>resolveHostedCompileInput(replica,grant.roomId,deps.readAsset),
  })),{compiler:!!deps.compileService});

  /**
   * Publish or apply a built change and answer honestly. Whatever was written
   * went into this call's replica, which is then closed; the answer says
   * "published" or "applied" only after a SECOND, fresh join finds the record on
   * the relay. Without that check a dropped connection would report a change
   * nobody will ever see.
   */
  const propose = (
    tool: "propose_changes" | "import_files",
    projectId: string,
    previewId: string | undefined,
    build: (binding: ReadBinding) =>
      | { refusal: Record<string, unknown> }
      | {
          /** Write the record; `born` accepted when the change is already applied. */
          publish: (
            project: CollabProject,
            born: "pending" | "accepted",
          ) => Promise<string>;
          status: (project: CollabProject, id: string) => string | undefined;
          change?: AutoChange;
          identity: Record<string, unknown>;
        },
  ): Promise<ToolResult> => {
    let roomId: string | undefined;
    let delivered:
      | {
          proposalId: string | undefined;
          check: (p: CollabProject) => boolean;
          /** Auto only: record how the confirmation went. */
          finish?: Extract<AutoOutcome, { kind: "applied" }>["finish"];
        }
      | undefined;
    return onProject(tool, projectId, async (binding, project, grant) => {
      const expectedRevision = previewId ? project.revision() : undefined;
      const built = build(binding);
      if ("refusal" in built) return jsonResult(built.refusal);

      // Auto: apply here and now, when the server is set up for it.
      let reviewed = "";
      if (built.change && grant.reviewMode === "auto") {
        if (deps.auto === undefined)
          reviewed =
            " (This project is set to Auto, but this server is not set up to apply changes itself, so the change waits for review like any other.)";
        else {
          const outcome = await autoApply(
            deps.auto,
            grant.roomId,
            project,
            built.change,
            async () => {
              const now = (await deps.listProjects()).find(
                (p) => p.projectId === projectId,
              );
              return now?.roomId !== grant.roomId ? null : now.reviewMode === "auto";
            },
            expectedRevision,
          );
          if (outcome.kind === "stopped")
            return jsonResult({
              status: outcome.status,
              message: outcome.message,
            });
          if (outcome.kind === "applied") {
            roomId = grant.roomId;
            // The resolved record: the change in Galley's own history.
            let id: string | undefined;
            try {
              id = await built.publish(project, "accepted");
            } catch {
              // The text is applied; without its record it cannot be confirmed.
            }
            delivered = {
              proposalId: id,
              check: (p) =>
                id !== undefined && built.status(p, id) === "accepted",
              finish: outcome.finish,
            };
            return jsonResult({
              status: "applied",
              proposalId: id,
              project: projectId,
              ...built.identity,
              message:
                "Applied to the project. Its owner can return to the state before this change from History in Galley.",
            });
          }
          if (outcome.why !== "")
            reviewed = ` (This project is set to Auto, but ${outcome.why}, so this change waits for review.)`;
        }
      }

      if (expectedRevision !== undefined && expectedRevision !== project.revision())
        return jsonResult({status:"stale_preview",message:"Preview again before publishing."});
      if (
        getPendingProposals(project).length +
          getPendingFileProposals(project).length >=
        MAX_PENDING_PROPOSALS
      )
        return jsonResult({
          status: "too_many_pending",
          message: `No proposal was published: ${MAX_PENDING_PROPOSALS} proposals are already waiting for review in this project. Ask its owner to open Galley and accept or reject them.`,
        });
      let id: string;
      try {
        id = await built.publish(project, "pending");
      } catch {
        return jsonResult({
          status: "publish_failed",
          message:
            "No proposal was published: the change was refused by the project's proposal limits.",
        });
      }
      roomId = grant.roomId;
      delivered = { proposalId: id, check: (p) => built.status(p, id) !== undefined };
      return jsonResult({
        status: "pending_review",
        proposalId: id,
        project: projectId,
        ...built.identity,
        message:
          "Published for review. The document has NOT changed: the change is applied only when the project's owner accepts it in Galley." +
          reviewed,
      });
    }).then(async (result) => {
      if (delivered === undefined || roomId === undefined) return result;
      const { check, finish } = delivered;
      for (let attempt = 0; attempt < DELIVERY_CHECKS; attempt++) {
        if (attempt > 0)
          await new Promise((r) => setTimeout(r, DELIVERY_CHECK_GAP_MS));
        try {
          if (await deps.withProject(roomId, check)) {
            await finish?.("applied");
            return result;
          }
        } catch (err) {
          if (!(err instanceof ProjectUnavailableError)) throw err;
        }
      }
      await finish?.("unconfirmed");
      return {
        isError: true,
        ...jsonResult({
          status: "unconfirmed",
          project: projectId,
          proposalId: delivered.proposalId,
          message: `${tool}: the ${finish ? "change" : "proposal"} could not be confirmed on the server. ` +
            (delivered.proposalId
              ? "Check get_proposal before retrying. Do not resubmit an unknown outcome."
              : "No record ID is available. Check the document and History before retrying."),
        }),
      };
    });
  };

  // Imports deliberately have no AutoChange, even for an Auto grant.
  server.registerTool("import_files", importFilesTool, args =>
    propose("import_files", args.project, undefined, ({ surface }) => {
      const prepared = prepareImport(surface, args);
      if ("refusal" in prepared) return { refusal: prepared.refusal };
      return {
        publish: p => publishFileProposal(p, prepared.input, CONNECTOR_AUTHOR),
        status: (p, id) => getFileProposal(p, id)?.status,
        identity: prepared.identity,
      };
    }),
  );

  server.registerTool(
    "propose_changes",
    proposalSpec(projectParam, textOperation),
    ({ project, request, ops, previewId, mailbox }) =>
      propose("propose_changes", project, previewId, ({ surface }) => {
        const seen = new Set<string>();
        const built: FileProposalOp[] = [];
        for (const op of ops) {
          const refusal = claimPath(seen, op.path);
          if (refusal !== null) return { refusal };
          const one = buildTextOp(surface, op, seen);
          if ("refusal" in one) return one;
          built.push(one.op);
        }
        const prepared = prepareProposal(surface, request, built, previewId, mailbox);
        if ("refusal" in prepared) return prepared;
        const { identity } = prepared;
        if (prepared.kind === "single") {
          return {
            publish: (p, born) =>
              publishProposal(p, prepared.input, CONNECTOR_AUTHOR, undefined, born),
            status: (p, id) => getProposal(p, id)?.status,
            change: singleFileChange(prepared.input),
            identity,
          };
        }
        return {
          publish: (p, born) =>
            publishFileProposal(p, prepared.input, CONNECTOR_AUTHOR, undefined, born),
          status: (p, id) => getFileProposal(p, id)?.status,
          change: fileSetChange(request, built),
          identity,
        };
      }),
  );
}
