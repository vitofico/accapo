/**
 * Binds the connector's HTTP surface to the deployment: the token and
 * connected-project records on the web service's data volume, the relay, and
 * the compile service. The connector only READS the data volume; what Auto
 * mode writes (checkpoints, the activity trail) goes to a volume of its own.
 */
import { listConnectedProjects, verifyConnectorToken } from "@galley/auth";
import { isActiveCapabilityRoom } from "@galley/shared";
import {
  FsCapabilityRoomRegistry,
  FsConnectorActivityLog,
  FsConnectorCheckpoints,
  FsConnectorTokenStore,
  FsSessionStore,
  KeyedMutex,
  eraseDisconnectedConnectorState,
} from "@galley/persistence";
import { connectorHistory, relayHistory } from "./history.js";
import { createHostedAssetReader } from "./compile-assets.js";
import { createHttpCompileService } from "../compile-client.js";
import type { ConnectorAppDeps } from "./app.js";
import type { HostedConfig } from "./config.js";
import { createProjectRunner } from "./room.js";

export function buildConnectorDeps(config: HostedConfig): ConnectorAppDeps {
  const tokens = new FsConnectorTokenStore(config.dataDir);
  const registry = new FsCapabilityRoomRegistry(config.dataDir);
  const accounts = new FsSessionStore(config.dataDir);
  const auto = config.stateDir ? autoStore(config.stateDir) : undefined;
  return {
    authenticate: async (token) => {
      try {
        const who = await verifyConnectorToken(tokens, token, Date.now());
        // ADR-0033 §3: a token for a closed account is refused.
        if (who === null || (await accounts.isUserClosed(who.userId)))
          return null;
        return who;
      } catch {
        return null; // an unreadable store denies; it never admits
      }
    },
    listProjects: (userId) =>
      listConnectedProjects(registry, userId, Date.now()),
    ...(config.webUrl ? { createProject: projectCreator(config.webUrl) } : {}),
    withProject: createProjectRunner(config.syncUrl),
    readAsset: createHostedAssetReader(config.syncUrl),
    ...(config.compileUrl !== undefined
      ? { compileService: createHttpCompileService(config.compileUrl) }
      : {}),
    ...(auto ? { auto } : {}),
    history: {
      relay: relayHistory(config.syncUrl),
      ...(auto ? { connector: connectorHistory(auto.checkpoints, auto.activity) } : {}),
    },
  };
}

// Only the configured web service may allocate a grant. Never follow a
// redirect with a client credential or relay an upstream error body.
export function projectCreator(webUrl: string, send = fetch) {
  return async (token: string, name: string): Promise<string> => {
    const response = await send(webUrl + "/auth/connector/projects", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (response.status !== 201) throw new Error("Project registration failed");
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("projectId" in result) ||
        typeof result.projectId !== "string" || !/^proj-[a-f0-9-]{36}$/.test(result.projectId))
      throw new Error("Invalid registration response");
    return result.projectId;
  };
}

function autoStore(stateDir: string) {
  const locks = new KeyedMutex();
  return {
    checkpoints: new FsConnectorCheckpoints(stateDir),
    activity: new FsConnectorActivityLog(stateDir),
    serialize: (room, op) => locks.run(room, op),
  } satisfies NonNullable<ConnectorAppDeps["auto"]>;
}

/**
 * Disconnecting a project promises that the server's copy of it goes away. The
 * relay erases its own; this erases the connector's checkpoints and trail.
 * Nothing is erased when the registry cannot be read or looks empty: a data
 * volume that failed to mount must not cost anyone their way back.
 */
export function createStateSweep(config: HostedConfig): () => Promise<void> {
  const { stateDir } = config;
  if (stateDir === undefined) return async () => {};
  const registry = new FsCapabilityRoomRegistry(config.dataDir);
  return async () => {
    try {
      const records = await registry.list();
      if (records.length === 0) return;
      const now = Date.now();
      const connected = new Set(
        records
          .filter((r) => r.kind === "connector" && isActiveCapabilityRoom(r, now))
          .map((r) => r.roomId),
      );
      await eraseDisconnectedConnectorState(stateDir, async (room) =>
        connected.has(room),
      );
    } catch {
      // Try again on the next pass.
    }
  };
}
