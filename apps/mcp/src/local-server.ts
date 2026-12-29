import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  createCatalog,
  CONTRACT_VERSION,
  type Capabilities,
} from "./catalog.js";
import {
  pairedCapabilities,
  registerControlTools,
  type ControlToolDeps,
} from "./control-tools.js";
import { projectsSpec } from "./project-tools.js";
import {
  GALLEY_MCP_SERVER_NAME,
  GALLEY_MCP_SERVER_VERSION,
  ROOM_PROJECT_ID,
  errorResult,
  jsonResult,
  registerProjectTools,
  type KernelTools,
} from "./server.js";

// Selection is explicit. A room never consults the saved browser pairing.
type LocalPreset =
  | ({ mode: "room" } & KernelTools)
  | ({ mode: "paired" } & ControlToolDeps)
  | { mode: "unconfigured" };

function roomCapabilities(preset: Exclude<LocalPreset, { mode: "paired" }>) {
  const tools = preset.mode === "room" ? preset : undefined;
  return {
    mode: preset.mode,
    compile: tools?.compileService
      ? "loopback"
      : tools?.compileBrowser
        ? "browser"
        : "unavailable",
    binaryUpload: tools?.uploadBinary ? "available" : "unavailable",
    historySourcesConfigured: [],
    pdfExport: "unavailable",
    imports: tools ? "manual_review" : "unavailable",
    ...(tools && { readLimits: tools.surface.readLimits }),
  } satisfies Capabilities;
}

export function createLocalServer(preset: LocalPreset): McpServer {
  const sdk = new McpServer({
    name: GALLEY_MCP_SERVER_NAME,
    version: GALLEY_MCP_SERVER_VERSION,
  });
  if (preset.mode === "paired") {
    const capabilities = pairedCapabilities(preset);
    const health: () => object = registerControlTools(
      createCatalog(sdk, capabilities, () => health()),
      preset,
      capabilities,
    );
    return sdk;
  }
  const capabilities = roomCapabilities(preset);
  const server = createCatalog(
    sdk,
    capabilities,
    preset.mode === "room" ? preset.liveness : undefined,
  );
  if (preset.mode === "unconfigured") return sdk;
  const tools = preset;
  server.registerTool("list_projects", projectsSpec, ({ cursor }) =>
    jsonResult({
      capabilities: { ...capabilities, contractVersion: CONTRACT_VERSION },
      projects:
        Number(cursor ?? 0) > 0
          ? []
          : [{ projectId: ROOM_PROJECT_ID, mainFile: tools.surface.mainPath }],
      truncated: false,
    }),
  );
  registerProjectTools(
    server,
    (project, tool) =>
      project === ROOM_PROJECT_ID
        ? tools
        : {
            refusal: errorResult(
              `${tool}: no project has that id. Call list_projects to see the one this session can reach.`,
              "project_unavailable",
            ),
          },
    {
      allowBinary: !!tools.uploadBinary,
      compiler: capabilities.compile !== "unavailable",
    },
  );
  return sdk;
}
