import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { bytesToBase64Url, base64UrlToBytes } from "@galley/collab";
import { parseKernelConfig, roomFingerprint, KERNEL_USAGE } from "./config.js";
import { resolveSiteUrl } from "./site-config.js";
import type { ControlKernelConfig, KernelConfig } from "./config.js";
import { createHttpCompileService } from "./compile-client.js";
import { joinRoom, ProjectNotReadyError, type KernelSession } from "./session.js";
import { joinControlRoom, runPairingHandshake } from "./control.js";
import { loadPairing, resolvePairingFile, savePairing } from "./pairing-store.js";
import { createProposalSequenceAllocator } from "./proposal-sequence.js";
import { createLocalServer } from "./local-server.js";

/** How long the last update to the relay may take when the bridge exits. */
const EXIT_FLUSH_MS = 500;

/** One spelling per relay: the URL parser settles case and default port, then trailing slashes go. */
const relayIdentity = (syncUrl: string): string => new URL(syncUrl).href.replace(/\/+$/, "");

/**
 * Refuse to take a saved pairing to another relay: its room would not answer there,
 * and the room id is a capability that relay must not see. Names the hosts only.
 */
function assertPairedRelay(pairedUrl: string, syncUrl: string): void {
  if (relayIdentity(pairedUrl) === relayIdentity(syncUrl)) return;
  const [paired, requested] = [new URL(pairedUrl).host, new URL(syncUrl).host];
  throw new Error(
    `the saved pairing belongs to the relay at ${paired}, but this start uses ` +
      (paired === requested ? "another scheme or path on that host" : requested) +
      ": start with the first address, or pair again from Settings → Agent Access",
  );
}

/** A supplied pairing code starts a new handshake. A launch with only a relay resumes the saved pairing. */
async function resolveControlAuthority(
  config: ControlKernelConfig,
): Promise<{ controlRoom: string; responseKey: Uint8Array }> {
  if (config.authSource === "args") {
    if (config.controlRoom === undefined || config.responseKey === undefined) {
      throw new Error("legacy control mode is missing its room/key (internal config error)");
    }
    return { controlRoom: config.controlRoom, responseKey: config.responseKey };
  }

  if (config.authSource === "durable") {
    const loaded = await loadPairing(process.env);
    const durable = loaded.pairing;
    if (durable !== null) {
      const responseKey = base64UrlToBytes(durable.responseKey);
      if (responseKey !== null && responseKey.length === 32) {
        if (durable.syncUrl !== undefined) assertPairedRelay(durable.syncUrl, config.syncUrl);
        console.error(
          "galley mcp kernel: resumed a durable pairing (no re-paste needed). " +
            `Control room ${roomFingerprint(durable.controlRoom)}`,
        );
        return { controlRoom: durable.controlRoom, responseKey };
      }
    }
    if (durable === null && loaded.reason !== "absent") {
      throw new Error(
        `the saved pairing at ${resolvePairingFile(process.env)} cannot be used on this machine: ` +
          "pair again from Settings → Agent Access",
      );
    }
    throw new Error(
      "no durable pairing and no --pairing-code: pair from Settings → Agent Access",
    );
  }

  if (config.pairingCode === undefined) {
    throw new Error("pairing mode is missing its code (internal config error)");
  }
  console.error("galley mcp kernel: running the pairing handshake with the supplied code");
  const result = await runPairingHandshake(config.pairingCode, { syncUrl: config.syncUrl });
  // Persist ONLY the control pairing (room + key) and its relay — best-effort; a write failure
  // is logged but the in-memory pairing still serves THIS run.
  try {
    await savePairing(
      {
        controlRoom: result.controlRoom,
        responseKey: bytesToBase64Url(result.responseKey),
        syncUrl: config.syncUrl,
      },
      process.env,
    );
    console.error(
      `galley mcp kernel: paired and stored durably (control room ${roomFingerprint(result.controlRoom)}) ` +
        "— future runs need no re-paste (re-pair only after a Revoke)",
    );
  } catch (err) {
    console.error(
      `galley mcp kernel: paired, but could not persist the pairing (${err instanceof Error ? err.message : String(err)}); ` +
        "this run works. Generate a new pairing code before the next run.",
    );
  }
  return { controlRoom: result.controlRoom, responseKey: result.responseKey };
}

/** Resolve access once, then serve both local presets on the same stdio lifecycle. */
async function main(): Promise<void> {
  const argv = await resolveSiteUrl(process.argv.slice(2), process.env);
  const config = parseKernelConfig(argv, process.env);
  if (config.mode === "help") {
    console.log(KERNEL_USAGE);
    return;
  }

  const bridge = await openLocalBridge(config);
  exitWhenDone(bridge.release);
  try {
    await bridge.server.connect(new StdioServerTransport());
  } catch (error) {
    bridge.release();
    throw error;
  }
  console.error(`galley mcp kernel listening on stdio (${bridge.summary})`);
}

async function openLocalBridge(config: KernelConfig) {
  const compileService =
    config.compileUrl !== undefined ? createHttpCompileService(config.compileUrl) : undefined;

  const compiler = compileService ? { compileService } : {};
  if (config.mode === "control") {
    for (const warning of config.warnings ?? []) console.error(`galley mcp kernel: ${warning}`);
    const { controlRoom, responseKey } = await resolveControlAuthority(config);
    const control = joinControlRoom({
      syncUrl: config.syncUrl,
      room: controlRoom,
      // HIGH-1: only responses HMAC-signed with this out-of-band key are accepted.
      responseKey,
    });
    let project: KernelSession | undefined;
    const server = createLocalServer({
      mode: "paired",
      joinProject: (room) => (project = joinRoom(room)),
      rpc: control.rpc,
      ...(config.readLimits ? { readLimits: config.readLimits } : {}),
      configuredSyncUrl: config.syncUrl,
      controlRoom,
      // ADR-0023 §1: the pairing secret also signs published proposals (derived
      // per-grant), so the project-room join needs it.
      responseKey,
      relayConnected: control.relayConnected,
      ...compiler,
      reserveProposalSequence: createProposalSequenceAllocator(),
    });
    return {
      server,
      release: () => {
        project?.destroy();
        control.destroy();
      },
      summary: `control room configured: ${roomFingerprint(controlRoom)}, compile ${compileService ? "loopback" : "browser"}`,
    };
  }

  // Discovery works while the browser is offline. Only calls requiring the
  // document wait for replication. The catalog redacts readiness failures.
  const session = joinRoom(config);
  // Observe the initial path even before the first tool call. Once it has
  // replicated, a later rename must not strand the bridge on that path.
  void session.whenFileReady().then(
    () => console.error("galley mcp kernel: joined room, initial file is live"),
    (error: unknown) =>
      console.error(
        `galley mcp kernel: ${error instanceof ProjectNotReadyError ? error.message : "The project is not ready."} ` +
          `Still serving room ${roomFingerprint(config.room)}; tool calls answer once the file is there.`,
      ),
  );
  return {
    server: createLocalServer({
      mode: "room",
      surface: session.surface,
      liveness: () => session.liveness(),
      whenReady: () => session.whenFileReady(),
      ...compiler,
    }),
    release: () => session.destroy(),
    summary: `room configured: ${roomFingerprint(config.room)}, compile ${compileService ? "loopback" : "not configured"}`,
  };
}

/**
 * Exit when the MCP client closes stdin, which is how the stdio transport asks
 * a server to shut down, or when a signal asks for it. The SDK's transport does
 * not watch for either, and the relay socket's reconnect loop would otherwise keep
 * the process running after its client has gone. Attached before connecting, so an
 * early close is not missed.
 *
 * Releasing tells the project that this agent's run is over. The process ends once
 * the relay has taken that and closed the socket, or after a short wait.
 */
function exitWhenDone(release: () => void): void {
  let leaving = false;
  const leave = (): void => {
    if (leaving) return;
    leaving = true;
    release();
    process.stdin.destroy();
    setTimeout(() => process.exit(0), EXIT_FLUSH_MS).unref();
  };
  process.stdin.once("end", leave);
  process.once("SIGTERM", leave);
  process.once("SIGINT", leave);
}

main().catch((err: unknown) => {
  // One honest line — the message, never a stack — then a non-zero exit.
  console.error(`galley mcp kernel failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
