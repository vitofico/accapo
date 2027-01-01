import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadPairing, savePairing } from "./pairing-store.js";
import {
  CollabConnection,
  CollabProject,
  WebSocketTransport,
  deriveBootstrap,
  getPendingProposals,
  mintPairingCode,
  readRunOpen,
  type WebSocketLike,
} from "@galley/collab";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { roomFingerprint } from "./config.js";
import { startFakeControlResponder } from "./fake-control-responder.js";
import { startFakePairingResponder } from "./pairing-test-responder.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * Drive the real `galley-mcp` executable over stdio. Startup and tool discovery
 * work without a live project. Re-pairing runs against a disposable relay.
 */

const BIN = fileURLToPath(new URL("../bin/galley-mcp.mjs", import.meta.url));

/** A loopback port with nothing listening: bind an ephemeral one, then release it. */
async function deadPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

describe("galley-mcp bin", () => {
  it.each([
    // A file written before the relay was stored resumes on whatever --sync names.
    ["an older file", undefined, "wss://relay.invalid"],
    ["another spelling of its relay", "wss://relay.invalid:443/", "wss://RELAY.invalid"],
  ])("resumes an authenticated durable pairing using only --sync (%s)", async (_, syncUrl, sync) => {
    const dir = await mkdtemp(join(tmpdir(), "galley-resume-"));
    const env = { GALLEY_MCP_PAIRING_FILE: join(dir, "pairing.json") };
    await savePairing({
      controlRoom: "share-0123456789abcdef0123456789abcdef",
      responseKey: Buffer.alloc(32, 7).toString("base64url"),
      ...(syncUrl !== undefined ? { syncUrl } : {}),
    }, env);
    const client = new Client({ name: "galley-resume-test", version: "0.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "--sync", sync],
      env,
      stderr: "ignore",
    });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools.some((t) => t.name === "list_projects")).toBe(true);
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("isolates an explicit room from saved pairing and resumes the same library afterwards", async () => {
    const dir = await mkdtemp(join(tmpdir(), "galley-presets-"));
    const env = { GALLEY_MCP_PAIRING_FILE: join(dir, "pairing.json") };
    const saved = {
      controlRoom: "share-0123456789abcdef0123456789abcdef",
      responseKey: Buffer.alloc(32, 7).toString("base64url"),
    };
    const sync = `ws://127.0.0.1:${await deadPort()}`;
    try {
      await savePairing(saved, env);
      for (const mode of ["room", "paired"] as const) {
        const client = new Client({ name: "preset-test", version: "2" });
        const room = mode === "room";
        const transport = new StdioClientTransport({
          command: process.execPath,
          args: [BIN, "--sync", sync, "--max-list-entries", "5",
            ...(room ? ["--room", "private-room", "--file", "/main.typ"] : [])],
          env,
          stderr: "pipe",
        });
        let log = "";
        transport.stderr?.on("data", chunk => { log += chunk.toString(); });
        try {
          await client.connect(transport);
          const result = await client.callTool({ name: "get_capabilities", arguments: {} });
          const payload = JSON.parse((result.content as { text: string }[])[0]!.text);
          expect(payload).toMatchObject({
            ok: true, data: { mode, contractVersion: 2, readLimits: { maxListEntries: 5 } },
          });
          const names = (await client.listTools()).tools.map(t => t.name).sort();
          expect(names).toEqual(payload.data.tools);
          expect(names.includes("open_project")).toBe(!room);
          if (room) {
            const listed = await client.callTool({ name: "list_projects", arguments: {} });
            expect(JSON.parse((listed.content as { text: string }[])[0]!.text).data.projects)
              .toMatchObject([{ projectId: "current" }]);
          }
          for (const secret of [saved.controlRoom, saved.responseKey, "private-room"])
            expect(log + JSON.stringify(payload)).not.toContain(secret);
        } finally {
          await client.close();
        }
      }
      expect(await loadPairing(env)).toEqual({ pairing: saved });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("pairs again with an explicit fresh code even when a previous pairing is stored", async () => {
    const dir = await mkdtemp(join(tmpdir(), "galley-repair-"));
    const env = { GALLEY_MCP_PAIRING_FILE: join(dir, "pairing.json") };
    const previous = {
      controlRoom: "share-0123456789abcdef0123456789abcdef",
      responseKey: Buffer.alloc(32, 7).toString("base64url"),
    };
    const replacement = {
      controlRoom: "share-fedcba9876543210fedcba9876543210",
      responseKey: Buffer.alloc(32, 8).toString("base64url"),
    };
    // Keep the relay outside this package's TypeScript compilation root.
    const syncServer = "../../sync/src/sync-server.js";
    const { startSyncServer } = (await import(syncServer)) as {
      startSyncServer: (port: number) => Promise<{ port: number; close(): Promise<void> }>;
    };
    const relay = await startSyncServer(0);
    const syncUrl = `ws://127.0.0.1:${relay.port}`;
    const code = mintPairingCode();
    const { pairingRoom } = await deriveBootstrap(code);
    const host = { doc: new Y.Doc() };
    const browser = new CollabConnection(
      host,
      new WebSocketTransport(() => new WebSocket(`${syncUrl}/${pairingRoom}`) as unknown as WebSocketLike),
      { author: { kind: "human", userId: "pairing-browser" } },
    );
    const stopResponder = startFakePairingResponder(host, code, { syncUrl, ...replacement });
    const client = new Client({ name: "galley-repair-test", version: "0.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "--sync", syncUrl, "--pairing-code", code],
      env,
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
    try {
      await savePairing(previous, env);
      browser.connect();
      await client.connect(transport, { timeout: 10_000 });
      const stored = (await loadPairing(env)).pairing;
      expect(stored?.controlRoom).toBe(replacement.controlRoom);
      expect(stored?.responseKey === replacement.responseKey).toBe(true);
      expect(stored?.syncUrl).toBe(syncUrl);
      expect((await client.listTools()).tools.some((tool) => tool.name === "list_projects")).toBe(true);
      await expect.poll(() => stderr).toContain(`control room configured: ${roomFingerprint(replacement.controlRoom)}`);
    } finally {
      await client.close();
      stopResponder();
      browser.destroy();
      host.doc.destroy();
      await relay.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("fails with a pairing instruction when durable authority is unavailable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "galley-no-pairing-"));
    const child = spawn(process.execPath, [BIN, "--sync", "ws://127.0.0.1:1"], {
      env: { ...process.env, GALLEY_MCP_PAIRING_FILE: join(dir, "missing.json") },
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    try {
      const code = await new Promise((resolve) => child.once("exit", resolve));
      expect(code).toBe(1);
      expect(stderr).toContain("no durable pairing");
      expect(stderr).toContain("Settings → Agent Access");
    } finally {
      child.kill();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("says that a saved pairing exists when it cannot be used, and keeps its content out of the log", async () => {
    const dir = await mkdtemp(join(tmpdir(), "galley-copied-pairing-"));
    const file = join(dir, "pairing.json");
    const saved = {
      controlRoom: "share-0123456789abcdef0123456789abcdef",
      responseKey: Buffer.alloc(32, 7).toString("base64url"),
    };
    await savePairing(saved, { GALLEY_MCP_PAIRING_FILE: file });
    await rm(join(dir, "integrity.key")); // as if only pairing.json had been copied
    const child = spawn(process.execPath, [BIN, "--sync", "ws://127.0.0.1:1"], {
      env: { ...process.env, GALLEY_MCP_PAIRING_FILE: file },
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    try {
      expect(await new Promise((resolve) => child.once("close", resolve))).toBe(1);
      expect(stderr).toContain(`the saved pairing at ${file} cannot be used on this machine`);
      expect(stderr).not.toContain("no durable pairing");
      for (const secret of Object.values(saved)) expect(stderr).not.toContain(secret);
    } finally {
      child.kill();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("refuses to take a saved pairing to another relay, and never contacts it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "galley-other-relay-"));
    const env = { GALLEY_MCP_PAIRING_FILE: join(dir, "pairing.json") };
    const saved = {
      controlRoom: "share-0123456789abcdef0123456789abcdef",
      responseKey: Buffer.alloc(32, 7).toString("base64url"),
    };
    let contacts = 0;
    const other = createServer((socket) => { contacts++; socket.destroy(); });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const { port } = other.address() as { port: number };
    const start = async (pairedOn: string, sync: string) => {
      await savePairing({ ...saved, syncUrl: pairedOn }, env);
      const child = spawn(process.execPath, [BIN, "--sync", sync], {
        env: { ...process.env, ...env },
        stdio: ["pipe", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
      try {
        expect(await new Promise((resolve) => child.once("close", resolve))).toBe(1);
      } finally {
        child.kill();
      }
      for (const secret of [...Object.values(saved), "user", "hidden"]) expect(stderr).not.toContain(secret);
      return stderr;
    };
    try {
      const moved = await start("wss://user:hidden@one.example/hidden", `ws://127.0.0.1:${port}/hidden`);
      expect(moved).toContain(`belongs to the relay at one.example, but this start uses 127.0.0.1:${port}`);
      expect(moved).toContain("start with the first address, or pair again");
      expect(await start(`ws://127.0.0.1:${port}/one`, `ws://127.0.0.1:${port}/two`))
        .toContain("another scheme or path on that host");
      expect(contacts).toBe(0);
    } finally {
      other.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("answers initialize and tools/list in per-project mode while the relay is unreachable", async () => {
    const port = await deadPort();
    const client = new Client({ name: "galley-mcp-bin-test", version: "0.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "--sync", `ws://127.0.0.1:${port}`, "--room", "probe-room", "--file", "/main.typ"],
      stderr: "ignore",
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "check_document",
        "get_capabilities",
        "get_context",
        "get_project",
        "get_proposal",
        "import_files",
        "list_bibliography",
        "list_files",
        "list_projects",
        "propose_changes",
        "read_file",
        "search_project",
        "semantic_search",
      ]);
    } finally {
      await client.close();
    }
  }, 30_000);

  it.each([
    ["room", "stdin"],
    ["room", "SIGTERM"],
    ["paired", "stdin"],
  ] as const)("ends its open run when a %s bridge is stopped by %s", async (mode, stop) => {
    const dir = await mkdtemp(join(tmpdir(), "galley-run-end-"));
    const env = { GALLEY_MCP_PAIRING_FILE: join(dir, "pairing.json") };
    const syncServer = "../../sync/src/sync-server.js";
    const { startSyncServer } = (await import(syncServer)) as {
      startSyncServer: (port: number) => Promise<{ port: number; close(): Promise<void> }>;
    };
    const relay = await startSyncServer(0);
    const syncUrl = `ws://127.0.0.1:${relay.port}`;
    const responseKey = new Uint8Array(32).fill(7);
    const controlRoom = "share-0123456789abcdef0123456789abcdef";
    await savePairing({ controlRoom, responseKey: Buffer.from(responseKey).toString("base64url") }, env);
    // The reviewer's browser: the project's owner in both modes.
    const responder = startFakeControlResponder({
      syncUrl, controlRoom, responseKey,
      projects: [{ projectId: "paper", name: "Paper", mainFile: "/main.typ", files: { "/main.typ": "body\n" } }],
    });
    const own = new CollabProject();
    own.create("/main.typ", "body\n", { kind: "human", userId: "u" });
    const connection = new CollabConnection(
      own,
      new WebSocketTransport(() => new WebSocket(`${syncUrl}/run-end`) as unknown as WebSocketLike),
      { author: { kind: "human", userId: "u" } },
    );
    connection.connect();
    const client = new Client({ name: "galley-run-end-test", version: "0.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "--sync", syncUrl, ...(mode === "room" ? ["--room", "run-end", "--file", "/main.typ"] : [])],
      env,
      stderr: "ignore",
    });
    try {
      await client.connect(transport);
      if (mode === "paired")
        await client.callTool({ name: "open_project", arguments: { project: "paper" } });
      const reviewed = mode === "room" ? own : [...responder.openedRooms.values()][0]!;
      // Paired calls wait for the verdict; the client quits before there is one.
      void client.callTool({
        name: "propose_changes",
        arguments: {
          project: mode === "room" ? "current" : "paper",
          request: "x",
          ops: [{ kind: "edit", path: "/main.typ", edits: [{ search: "body", replace: "text" }] }],
        },
      }).catch(() => {});
      await expect.poll(() => getPendingProposals(reviewed).length, { timeout: 10_000 }).toBe(1);
      const runId = getPendingProposals(reviewed)[0]!.runId!;
      expect(readRunOpen(reviewed, runId)).toBe(true);
      if (stop === "SIGTERM") process.kill(transport.pid!, "SIGTERM");
      else void client.close();
      await expect.poll(() => readRunOpen(reviewed, runId), { timeout: 5_000 }).toBe(false);
    } finally {
      await client.close();
      responder.stop();
      connection.destroy();
      own.destroy();
      await relay.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("exits cleanly when the client closes stdin, the stdio transport's shutdown signal", async () => {
    const port = await deadPort();
    const child = spawn(
      process.execPath,
      [BIN, "--sync", `ws://127.0.0.1:${port}`, "--room", "probe-room", "--file", "/main.typ"],
      { stdio: ["pipe", "ignore", "ignore"] },
    );
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    child.stdin.end();
    const code = await Promise.race([
      exited,
      new Promise<"still running">((resolve) => setTimeout(() => resolve("still running"), 15_000)),
    ]);
    if (code === "still running") child.kill("SIGKILL");
    expect(code).toBe(0);
  }, 30_000);
});
