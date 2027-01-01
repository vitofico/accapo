import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  projectRoomViolation,
  projectSyncUrlViolation,
  projectGrantViolation,
  registerControlTools,
  buildBrowserCompiler,
  CONTROL_TOOL_LIMITS,
  OPEN_PROJECT_RPC_TIMEOUT_MS,
  type ControlToolDeps,
} from "./control-tools.js";
import { COMPILE_PENDING_REFUSAL, type ControlRpcOutcome } from "./control.js";
import type { KernelSession } from "./session.js";
import { CollabProject } from "@galley/collab";
import { createToolSurface, READ_LIMITS } from "./surface.js";

/**
 * The open_project handoff posture (#16.3a, ADR-0021), pinned pure: the
 * responder is just another peer, so the room id and syncUrl it returns are
 * validated BEFORE the kernel joins anything. These are the rules a hostile
 * responder runs into.
 */

const CONTROL_ROOM = "ctl-0123456789abcdef";
const CONFIGURED = "ws://relay.example:1234";
/** A fixed 32-byte pairing secret for the deps (ADR-0023 §1 proposal signing). */
const RESPONSE_KEY = new Uint8Array(32).fill(7);

describe("projectRoomViolation — the open_project room id gate", () => {
  it.each([
    "share-0c5e9d8a-aaaa-bbbb-cccc-1234567890ab", // mintShareRoom (uuid)
    `share-${"a1".repeat(16)}`, // mintShareRoom (hex fallback)
  ])("accepts the freshly minted share room %s", (room) => {
    expect(projectRoomViolation(room, CONTROL_ROOM)).toBeNull();
  });

  it.each([
    ["proj-12345678-1234-1234-1234-123456789012", /share/], // a stable project id is NOT a capability
    ["share-short", /share/], // too little entropy after the prefix
    ["share-../../../etc/passwd", /share/], // hostile charset
    ["share-room with spaces and length", /share/],
    ["", /share/],
  ])("refuses %s", (room, want) => {
    expect(projectRoomViolation(room, CONTROL_ROOM)).toMatch(want);
  });

  it("refuses the control room itself even if it were share-shaped", () => {
    const shareShaped = `share-${"f".repeat(32)}`;
    expect(projectRoomViolation(shareShaped, shareShaped)).toMatch(/control room/);
  });

  it("refuses an over-length room id", () => {
    expect(
      projectRoomViolation(`share-${"a".repeat(CONTROL_TOOL_LIMITS.maxRoomChars)}`, CONTROL_ROOM),
    ).toMatch(/exceeds/);
  });
});

describe("projectSyncUrlViolation — the open_project relay gate (local-first)", () => {
  it.each([
    "ws://localhost:1234",
    "ws://127.0.0.1:4444", // loopback: any port
    "wss://[::1]:1234",
    "ws://127.8.9.10:1234",
  ])("accepts the loopback relay %s regardless of the configured relay", (url) => {
    expect(projectSyncUrlViolation(url, CONFIGURED)).toBeNull();
  });

  it("accepts EXACTLY the configured relay (same scheme, host, port, path)", () => {
    expect(projectSyncUrlViolation("ws://relay.example:1234", CONFIGURED)).toBeNull();
    expect(projectSyncUrlViolation("ws://relay.example:1234/", CONFIGURED)).toBeNull();
  });

  it.each([
    ["ws://attacker.example:1234", /foreign relay/], // different host
    ["ws://relay.example:9999", /foreign relay/], // different port
    ["wss://relay.example:1234", /foreign relay/], // scheme downgrade/upgrade mismatch
    ["ws://relay.example:1234/other", /foreign relay/], // different path
    ["http://relay.example:1234", /ws:\/\/ or wss:\/\//], // not a websocket URL
    ["ws://user:pass@relay.example:1234", /credentials/],
    ["ws://relay.example:1234?inject=1", /query or fragment/],
    ["ws://relay.example:1234#frag", /query or fragment/],
    ["ws://", /not a valid URL/],
  ])("refuses %s", (url, want) => {
    expect(projectSyncUrlViolation(url, CONFIGURED)).toMatch(want);
  });

  it("refuses an over-length syncUrl before parsing it", () => {
    const huge = `ws://localhost:1234/${"a".repeat(CONTROL_TOOL_LIMITS.maxSyncUrlChars)}`;
    expect(projectSyncUrlViolation(huge, CONFIGURED)).toMatch(/exceeds/);
  });

  it("loopback acceptance also rejects credentialed/query'd URLs (checks compose)", () => {
    expect(projectSyncUrlViolation("ws://u:p@localhost:1234", CONFIGURED)).toMatch(/credentials/);
    expect(projectSyncUrlViolation("ws://localhost:1234?x=1", CONFIGURED)).toMatch(/query/);
  });

  it("the foreign-relay violation DESCRIBES the failure — it quotes neither the offered nor the configured URL (Security round 3)", () => {
    const offered = "ws://attacker.example:6666";
    const violation = projectSyncUrlViolation(offered, CONFIGURED) ?? "";
    expect(violation).toMatch(/foreign relay/);
    expect(violation).not.toContain(offered);
    expect(violation).not.toContain("attacker.example"); // hostile peer text
    expect(violation).not.toContain(CONFIGURED);
    expect(violation).not.toContain("relay.example"); // deployment detail
  });
});

describe("projectGrantViolation — the open_project grantId gate (ADR-0023 §1)", () => {
  it.each([
    "g0aBcDeF1234_-ZyXwVu", // a mintGrantId-shaped base64url token
    "a", // minimal non-empty
    "A-Za-z0-9_-",
  ])("accepts the base64url token %s", (grantId) => {
    expect(projectGrantViolation(grantId)).toBeNull();
  });

  it.each([
    ["", /non-empty/],
    ["a".repeat(CONTROL_TOOL_LIMITS.maxGrantIdChars + 1), /exceeds/],
    ["has a space", /base64url/],
    ["has/slash", /base64url/],
    ["has.dot", /base64url/],
  ])("refuses %s", (grantId, want) => {
    expect(projectGrantViolation(grantId)).toMatch(want);
  });
});

/**
 * A minimal fake McpServer that just CAPTURES the tool callbacks
 * registerControlTools installs, so we can invoke `open_project` directly and
 * inspect the RPC timeout it passes — no client/transport plumbing needed.
 */
function captureControlTools(deps: ControlToolDeps): {
  open: (args: { project: string }) => Promise<unknown>;
  create: (args: { name: string }) => Promise<unknown>;
} {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const fakeServer = {
    registerTool: (name: string, _schema: unknown, cb: (args: Record<string, unknown>) => Promise<unknown>) => {
      tools.set(name, cb);
    },
  } as unknown as McpServer;
  registerControlTools(fakeServer, deps);
  return {
    open: (args) => tools.get("open_project")!(args),
    create: (args) => tools.get("create_project")!(args),
  };
}

describe("open_project RPC timeout (#16.3)", () => {
  it("invokes the open_project rpc with the long (120s) human-consent timeout, not the default", async () => {
    const calls: Array<{ op: string; timeoutMs: number | undefined }> = [];
    const rpc = async (
      op: string,
      _params: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<ControlRpcOutcome> => {
      calls.push({ op, timeoutMs });
      // Refuse so the kernel never tries to join a room (we only assert the wait).
      return { ok: false, error: "declined" };
    };
    const tools = captureControlTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    await tools.open({ project: "proj-1" });
    const openCall = calls.find((c) => c.op === "open_project");
    expect(openCall).toBeDefined();
    expect(openCall!.timeoutMs).toBe(OPEN_PROJECT_RPC_TIMEOUT_MS);
    expect(OPEN_PROJECT_RPC_TIMEOUT_MS).toBe(120_000);
  });

  it("honors an injected openProjectRpcTimeoutMs override", async () => {
    let seen: number | undefined;
    const rpc = async (
      op: string,
      _params: Record<string, unknown>,
      timeoutMs?: number,
    ): Promise<ControlRpcOutcome> => {
      if (op === "open_project") seen = timeoutMs;
      return { ok: false, error: "declined" };
    };
    const tools = captureControlTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
      openProjectRpcTimeoutMs: 5_000,
    });
    await tools.open({ project: "proj-1" });
    expect(seen).toBe(5_000);
  });
});

type CreateResultLike = { isError?: boolean; content: { type: string; text: string }[] };

describe("create_project control tool (F1)", () => {
  it("forwards {name} as the rpc params and re-emits the validated {projectId, name}", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const rpc = async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
      calls.push({ op, params });
      return { ok: true, result: { projectId: "proj-x", name: "My Doc" } };
    };
    const t = captureControlTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = (await t.create({ name: "My Doc" })) as CreateResultLike;
    expect(calls).toEqual([{ op: "create_project", params: { name: "My Doc" } }]);
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      projectId: "proj-x", name: "My Doc", projectPath: "/p/proj-x", nextAction: "open_project",
    });
  });

  it("escapes control characters in the returned name (no faked output lines)", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: { projectId: "proj-x", name: "Evil\nName\tHere" },
    });
    const t = captureControlTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = (await t.create({ name: "ignored" })) as CreateResultLike;
    const name = (JSON.parse(result.content[0]!.text) as { name: string }).name;
    expect(name).not.toContain("\n");
    expect(name).not.toContain("\t");
    expect(name).toContain("\\n");
  });

  it("maps an ok:false rpc outcome to an errorResult", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: false, error: "timed out" });
    const t = captureControlTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = (await t.create({ name: "My Doc" })) as CreateResultLike;
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/create_project:/);
  });

  it("refuses a malformed rpc result (missing/empty projectId or over-long name) with /invalid response/", async () => {
    const longName = "x".repeat(CONTROL_TOOL_LIMITS.maxNameChars + 1);
    for (const bad of [
      { name: "ok" }, // missing projectId
      { projectId: "", name: "ok" }, // empty projectId
      { projectId: "proj-x", name: longName }, // name over the cap
    ]) {
      const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: true, result: bad });
      const t = captureControlTools({
        rpc,
        configuredSyncUrl: CONFIGURED,
        controlRoom: CONTROL_ROOM,
        responseKey: RESPONSE_KEY,
      });
      const result = (await t.create({ name: "My Doc" })) as CreateResultLike;
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/invalid response/);
    }
  });
});

// ---------------------------------------------------------------------------
// #1 slice 1 — the consent-gated CONTENT tools in control mode.
// ---------------------------------------------------------------------------

type ToolResultLike = { isError?: boolean; content: { type: string; text: string }[] };

/**
 * A duplicate-name-refusing fake McpServer whose registerTool returns a
 * REMOVABLE handle (the real SDK contract), so unintended removal is
 * observable: a duplicate registration throws exactly like the SDK would.
 */
function captureContentTools(deps: ControlToolDeps): {
  names: () => string[];
  removed: string[];
  call: (name: string, args: Record<string, unknown>) => Promise<ToolResultLike>;
} {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const removed: string[] = [];
  const fakeServer = {
    registerTool: (
      name: string,
      _schema: unknown,
      cb: (args: Record<string, unknown>) => Promise<unknown>,
    ) => {
      if (tools.has(name)) throw new Error(`Tool ${name} is already registered`);
      tools.set(name, cb);
      return {
        remove: () => {
          tools.delete(name);
          removed.push(name);
        },
      };
    },
  } as unknown as McpServer;
  registerControlTools(fakeServer, deps);
  return {
    names: () => [...tools.keys()],
    removed,
    call: async (name, args) => (await tools.get(name)!(args)) as ToolResultLike,
  };
}

const okRpc =
  (record?: Array<{ op: string; params: Record<string, unknown> }>) =>
  async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
    record?.push({ op, params });
    return { ok: true, result: { text: "1| hello from the project", summary: "1 lines" } };
  };

describe("control-mode content tools — registration + dispatch (#1 slice 1)", () => {
  it("project operations before open return no_project_attached without calling the browser", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const t = captureContentTools({
      rpc: okRpc(calls),
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    for (const [name, args] of [
      ["get_context", { query: "body" }],
      ["compile", {}],
      ["propose_changes", { request: "x", ops: [{ kind: "edit", path: "/main.typ", edits: [{ search: "body", replace: "new" }] }] }],
      ["propose_changes", { request: "x", ops: [{ kind: "create", path: "/new.typ", text: "new" }] }],
      ["export_document", {}],
    ] as const) {
      const result = await t.call(name, { project: "proj-1", ...args });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(result.content[0]!.text)).toEqual({
        status: "no_project_attached",
        message: "Call open_project with this project first; a person approves it in Galley.",
      });
    }
    expect(calls).toEqual([]);
  });

  it("reads the open project from its session and non-open projects through the browser", async () => {
    const project = new CollabProject();
    project.create("/main.typ", "session text\n", { kind: "human", userId: "u1" });
    const surface = createToolSurface(project, "/main.typ", { kind: "agent", runId: "mcp" });
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const fakeSession = {
      surface,
      whenFileReady: async () => undefined,
      liveness: () => ({ relayConnected: true, browserAttached: true, humanPeers: 1, lastBrowserSeenMs: 1 }),
      destroy: () => undefined,
    } as unknown as KernelSession;
    const t = captureContentTools({
      rpc: async (op, params) => {
        calls.push({ op, params });
        return op === "open_project"
          ? { ok: true, result: {
              syncUrl: "ws://localhost:1234", room: `share-${"a1".repeat(16)}`,
              projectId: "proj-1", mainFile: "/main.typ", grantId: "g0aBcDeF1234_-ZyXwVu",
            } }
          : op === "read_file"
            ? { ok: true, result: { rawText: "browser text" } }
            : { ok: true, result: { text: "browser text", summary: "1 lines" } };
      },
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
      readLimits: { defaultContextChars: READ_LIMITS.minContextChars },
      joinProject: (config) => {
        expect(config.readLimits).toEqual({ defaultContextChars: READ_LIMITS.minContextChars });
        return fakeSession;
      },
    });
    const opened = await t.call("open_project", { project: "proj-1" });
    expect(opened.isError).toBeFalsy();
    expect(calls).toEqual([{ op: "open_project", params: { projectId: "proj-1" } }]);
    calls.length = 0;

    const listed = await t.call("list_files", { project: "proj-1" });
    expect(listed.isError).toBeFalsy();
    const payload = JSON.parse(listed.content[0]!.text);
    expect(payload.files).toEqual([{
      path: "/main.typ", sizeBytes: 13, sizeExact: true, duplicate: false,
    }]);
    expect(payload.liveness).toEqual(fakeSession.liveness());
    const read = await t.call("read_file", { project: "proj-1", path: "/main.typ" });
    expect(read.isError).toBeFalsy();
    expect(JSON.parse(read.content[0]!.text)).toEqual({ text: "session text\n", liveness: fakeSession.liveness() });
    expect(calls).toEqual([]);

    for (const [name, params] of [["list_files", {}], ["read_file", { path: "/notes.typ" }]] as const) {
      const result = await t.call(name, { project: "proj-other", ...params });
      expect(result.isError).toBeFalsy();
      expect(result.content[0]!.text).toBe("browser text");
    }
    expect(calls).toEqual([
      { op: "list_files", params: { projectId: "proj-other", offset: 0, limit: READ_LIMITS.maxListEntries } },
      { op: "read_file", params: { projectId: "proj-other", path: "/notes.typ", maxFileBytes: READ_LIMITS.maxFileBytes } },
    ]);

    for (const [name, args] of [
      ["get_context", { query: "body" }],
      ["compile", {}],
      ["propose_changes", { request: "x", ops: [{ kind: "edit", path: "/main.typ", edits: [{ search: "body", replace: "new" }] }] }],
      ["propose_changes", { request: "x", ops: [{ kind: "create", path: "/new.typ", text: "new" }] }],
      ["export_document", {}],
    ] as const) {
      const result = await t.call(name, { project: "proj-other", ...args });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(result.content[0]!.text)).toEqual({
        status: "already_open",
        projectId: "proj-1",
        message: "this kernel session is already bound to another project — restart the kernel to work on a different one",
      });
    }
    expect(calls).toHaveLength(2);
    project.destroy();
  });

  it("control mode registers search_project / list_files / read_file alongside the metadata tools", () => {
    const t = captureContentTools({
      rpc: okRpc(),
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    for (const name of [
      "list_projects",
      "list_versions",
      "open_project",
      "search_project",
      "list_files",
      "read_file",
      "list_bibliography",
      "get_version",
    ]) {
      expect(t.names()).toContain(name);
    }
  });

  it("list_bibliography forwards only {projectId} and re-emits the validated text", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const t = captureContentTools({
      rpc: okRpc(calls),
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = await t.call("list_bibliography", { project: "proj-1" });
    expect(calls).toEqual([{ op: "list_bibliography", params: { projectId: "proj-1" } }]);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toBe("1| hello from the project");
  });

  it("list_bibliography consent-required surfaces the clean 'grant it in Settings' error", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: false,
      error: "consent-required: file access for this project has not been granted",
    });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("list_bibliography", { project: "proj-1" });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toMatch(/Settings → Agent Access/);
  });

  it("read_file supplies the byte cap and refuses numbered previews even with default limits", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const t = captureContentTools({
      rpc: okRpc(calls),
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = await t.call("read_file", { project: "proj-1", path: "/main.typ" });
    expect(calls).toEqual([{ op: "read_file", params: { projectId: "proj-1", path: "/main.typ", maxFileBytes: READ_LIMITS.maxFileBytes } }]);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Update Accapo or open the project");
  });

  it("refuses a version read with a cursor before contacting the browser", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const t = captureContentTools({
      rpc: okRpc(calls), configuredSyncUrl: CONFIGURED, controlRoom: CONTROL_ROOM, responseKey: RESPONSE_KEY,
    });
    const result = await t.call("get_version", { project: "proj-1", versionId: "v1", path: "/main.typ", cursor: "1" });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("get_version list forwards {projectId, versionId} and re-emits the validated {files, truncated}", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const rpc = async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
      calls.push({ op, params });
      return {
        ok: true,
        result: {
          files: [
            { path: "/main.typ", size: 12 },
            { path: "/old.typ", size: 3, secret: "DROP ME" },
          ],
          truncated: false,
          extra: "DROP ME TOO",
        },
      };
    };
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = await t.call("get_version", { project: "proj-1", versionId: "v1" });
    expect(calls).toEqual([
      { op: "list_version_files", params: { projectId: "proj-1", versionId: "v1", offset: 0 } },
    ]);
    expect(result.isError).toBeUndefined();
    const json = JSON.parse(result.content[0]!.text) as {
      files: { path: string; size: number }[];
      truncated: boolean;
    };
    expect(json.files).toEqual([
      { path: "/main.typ", size: 12 },
      { path: "/old.typ", size: 3 },
    ]);
    expect(json.truncated).toBe(false);
    // Extra peer fields are dropped, never re-emitted.
    expect(result.content[0]!.text).not.toContain("DROP ME");
  });

  it("get_version with a path forwards {projectId, versionId, path} and re-emits the validated text", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const rpc = async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
      calls.push({ op, params });
      return { ok: true, result: { text: "= Title at v1", summary: "DROP" } };
    };
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = await t.call("get_version", {
      project: "proj-1",
      versionId: "v1",
      path: "/main.typ",
    });
    expect(calls).toEqual([
      {
        op: "read_version_file",
        params: { projectId: "proj-1", versionId: "v1", path: "/main.typ" },
      },
    ]);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toBe("= Title at v1");
  });

  it("a version-file consent-required refusal surfaces as the clean 'grant it in Settings' error", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: false,
      error: "consent-required: file access for this project has not been granted",
    });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("get_version", {
      project: "proj-1",
      versionId: "v1",
      path: "/main.typ",
    });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toMatch(/Settings → Agent Access/);
  });

  it("search_project forwards {projectId, query}; list_files requests the first bounded page", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const t = captureContentTools({
      rpc: okRpc(calls),
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    await t.call("search_project", { project: "proj-1", query: "hello" });
    await t.call("list_files", { project: "proj-1" });
    expect(calls).toEqual([
      { op: "search_project", params: { projectId: "proj-1", query: "hello" } },
      { op: "list_files", params: { projectId: "proj-1", offset: 0, limit: READ_LIMITS.maxListEntries } },
    ]);
  });

  it("a consent-required refusal surfaces as the clean 'grant it in Settings' error", async () => {
    // What the rpc layer actually yields since MEDIUM-3: its LOCAL
    // consent-required line (the verified browser refusal never passes through).
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: false,
      error:
        "consent-required: the browser has not granted file access for this project in this session",
    });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = await t.call("read_file", { project: "proj-1", path: "/main.typ" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Settings → Agent Access");
    expect(result.content[0]!.text).toContain("Allow file access (this session)");
    expect(result.content[0]!.text).toContain('"proj-1"');
  });

  it("a non-consent refusal is relayed as-is (one honest line)", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: false,
      error: "no responder answered 'read_file' within 10000ms — open Galley …",
    });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const result = await t.call("read_file", { project: "proj-1", path: "/main.typ" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/^read_file: no responder answered/);
  });

  it.each([
    ["a non-object result", "just a string"],
    ["a result missing text", { summary: "x" }],
    ["an ill-typed text", { text: 42 }],
    ["over-cap text", { text: "x".repeat(CONTROL_TOOL_LIMITS.maxToolTextChars + 1) }],
  ])("%s from the responder is refused, never relayed", async (_name, result) => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: true, result });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("read_file", { project: "proj-1", path: "/main.typ" });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toContain("invalid response");
  });

  it("control mode registers request_restore alongside the metadata + content tools (B3)", () => {
    const t = captureContentTools({
      rpc: okRpc(),
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    expect(t.names()).toContain("request_restore");
  });

  it("request_restore forwards {projectId, versionId} and relays {status, proposalId} — NEVER mutates", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const rpc = async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
      calls.push({ op, params });
      return { ok: true, result: { status: "restore_proposed", proposalId: "prop-abc", drop: "X" } };
    };
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("request_restore", { project: "proj-1", versionId: "v1" });
    // The kernel ONLY triggers the proposal — exactly one control RPC, no join/write.
    expect(calls).toEqual([
      { op: "request_restore_version", params: { projectId: "proj-1", versionId: "v1" } },
    ]);
    expect(out.isError).toBeUndefined();
    const json = JSON.parse(out.content[0]!.text) as { status: string; proposalId: string };
    expect(json.status).toBe("restore_proposed");
    expect(json.proposalId).toBe("prop-abc");
    // Extra peer fields are dropped, never re-emitted.
    expect(out.content[0]!.text).not.toContain("drop");
  });

  it("request_restore relays a no_changes status (no proposal minted)", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: true, result: { status: "no_changes" } });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("request_restore", { project: "proj-1", versionId: "v1" });
    expect(out.isError).toBeUndefined();
    const json = JSON.parse(out.content[0]!.text) as { status: string };
    expect(json.status).toBe("no_changes");
  });

  it("request_restore consent-required surfaces the clean 'grant it in Settings' error", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: false,
      error: "consent-required: file access for this project has not been granted",
    });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("request_restore", { project: "proj-1", versionId: "v1" });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toMatch(/Settings → Agent Access/);
  });

  // C2: the domain outcomes ride on ok:true as STRUCTURED statuses (NOT refusals),
  // each with a kernel-local human message — so they survive the rpc layer's
  // refusal-flattening and the agent can tell them apart.
  it.each([
    ["not_open", /not open/i],
    ["unknown_version", /no such version/i],
    ["too_large", /too large/i],
    ["conflict", /duplicate|ambiguous/i],
  ])("request_restore relays the %s status (ok, not an error) with a helpful message", async (status, wantMsg) => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: true, result: { status } });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("request_restore", { project: "proj-1", versionId: "v1" });
    // NOT an error result — a structured status the agent can branch on.
    expect(out.isError).toBeUndefined();
    const json = JSON.parse(out.content[0]!.text) as { status: string; message: string };
    expect(json.status).toBe(status);
    expect(json.message).toMatch(wantMsg);
    // A non-proposed status never carries a proposalId.
    expect(JSON.parse(out.content[0]!.text)).not.toHaveProperty("proposalId");
  });

  it.each([
    ["a non-object result", "just a string"],
    ["a missing status", { proposalId: "p" }],
    ["an ill-typed status", { status: 42 }],
    ["an unknown status", { status: "applied_directly" }],
  ])("an invalid request_restore result (%s) is refused, never relayed", async (_n, result) => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: true, result });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
    });
    const out = await t.call("request_restore", { project: "proj-1", versionId: "v1" });
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toContain("invalid response");
  });

  it("a successful open_project preserves the entire static tool list without retiring content tools", async () => {
    let openCalls = 0;
    const rpc = async (op: string): Promise<ControlRpcOutcome> => {
      if (op === "open_project") {
        openCalls += 1;
        return {
          ok: true,
          result: {
            syncUrl: "ws://localhost:1234",
            room: `share-${"a1".repeat(16)}`,
            projectId: "proj-1",
            mainFile: "/main.typ",
            grantId: "g0aBcDeF1234_-ZyXwVu",
          },
        };
      }
      return { ok: false, error: "unexpected op" };
    };
    const fakeSession = {
      surface: { filePath: "/main.typ", mainPath: "/renamed.typ" },
      whenFileReady: async () => undefined,
      destroy: () => undefined,
    } as unknown as KernelSession;
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
      joinProject: () => fakeSession,
      projectReadyTimeoutMs: 100,
    });
    const before = t.names().sort();
    const result = await t.call("open_project", { project: "proj-1" });
    expect(result.isError).not.toBe(true);
    expect(t.removed).toEqual([]);
    expect(t.names().sort()).toEqual(before);
    expect(before).toEqual([
      "check_document", "compile", "create_project", "export_document", "get_context", "get_project",
      "get_proposal", "get_version", "import_files", "list_bibliography", "list_files", "list_projects",
      "list_versions", "open_project", "preview_changes", "propose_changes", "read_file", "request_restore",
      "search_project", "semantic_search",
    ]);
    const reused = await t.call("open_project", { project: "proj-1" });
    expect(JSON.parse(reused.content[0]!.text)).toMatchObject({
      status: "opened", projectId: "proj-1", mainFile: "/renamed.typ", reused: true,
    });
    expect(openCalls).toBe(1);
    const other = await t.call("open_project", { project: "proj-other" });
    expect(JSON.parse(other.content[0]!.text).status).toBe("already_open");
    expect(openCalls).toBe(1);
  });

  it("open_project binds the responder's grantId onto the joined session (ADR-0023 §1)", async () => {
    const GRANT = "g0aBcDeF1234_-ZyXwVu";
    const rpc = async (op: string): Promise<ControlRpcOutcome> => {
      if (op === "open_project") {
        return {
          ok: true,
          result: {
            syncUrl: "ws://localhost:1234",
            room: `share-${"a1".repeat(16)}`,
            projectId: "proj-1",
            mainFile: "/main.typ",
            grantId: GRANT,
          },
        };
      }
      return { ok: false, error: "unexpected op" };
    };
    let joinedWith:
      | { grantId: string; controlRoom: string; projectId: string; responseKey: Uint8Array }
      | undefined;
    const fakeSession = {
      surface: { filePath: "/main.typ" },
      whenFileReady: async () => undefined,
      destroy: () => undefined,
    } as unknown as KernelSession;
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
      joinProject: (config) => {
        joinedWith = config;
        return fakeSession;
      },
      projectReadyTimeoutMs: 100,
    });
    const result = await t.call("open_project", { project: "proj-1" });
    expect(result.isError).not.toBe(true);
    // The kernel joins the room CARRYING the full signing scope — Task 4 derives
    // the per-grant signing key from these: grantId + controlRoom + projectId +
    // the pairing secret (responseKey), plus syncUrl/room from the handoff.
    expect(joinedWith?.grantId).toBe(GRANT);
    expect(joinedWith?.controlRoom).toBe(CONTROL_ROOM);
    expect(joinedWith?.projectId).toBe("proj-1");
    expect(joinedWith?.responseKey).toBe(RESPONSE_KEY);
  });

  it("open_project refuses a bad-charset grantId from the responder (fail closed, no join)", async () => {
    const rpc = async (op: string): Promise<ControlRpcOutcome> => {
      if (op === "open_project") {
        return {
          ok: true,
          result: {
            syncUrl: "ws://localhost:1234",
            room: `share-${"a1".repeat(16)}`,
            projectId: "proj-1",
            mainFile: "/main.typ",
            grantId: "has a space",
          },
        };
      }
      return { ok: false, error: "unexpected op" };
    };
    let joined = false;
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
      joinProject: () => {
        joined = true;
        return {
          surface: { filePath: "/main.typ" },
          whenFileReady: async () => undefined,
          destroy: () => undefined,
        } as unknown as KernelSession;
      },
      projectReadyTimeoutMs: 100,
    });
    const result = await t.call("open_project", { project: "proj-1" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/grantId/);
    expect(joined).toBe(false); // never joined a room with a malformed grant
  });

  // --- F9/F5: open_project wires the browser-routed compile seam ----------------
  // The per-project `compile` tool routes through the BROWSER when (and only when)
  // no loopback compileService is configured. Driven via the fake rpc.

  const openProjectRpc =
    (extra?: (op: string, params: Record<string, unknown>) => ControlRpcOutcome | undefined) =>
    async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
      if (op === "open_project") {
        return {
          ok: true,
          result: {
            syncUrl: "ws://localhost:1234",
            room: `share-${"a1".repeat(16)}`,
            projectId: "proj-1",
            mainFile: "/main.typ",
            grantId: "g0aBcDeF1234_-ZyXwVu",
          },
        };
      }
      const handled = extra?.(op, params);
      if (handled !== undefined) return handled;
      return { ok: false, error: "unexpected op" };
    };

  const fakeJoinSession = (): KernelSession =>
    ({
      surface: { filePath: "/main.typ", compileInput: () => "= doc\nbody" },
      whenFileReady: async () => undefined,
      liveness: () => ({ state: "watched" }),
      destroy: () => undefined,
    }) as unknown as KernelSession;

  it("open_project wires a browser-routed compile when NO loopback service is configured", async () => {
    const calls: Array<{ op: string; params: Record<string, unknown> }> = [];
    const rpc = openProjectRpc((op, params) => {
      if (op === "compile") {
        calls.push({ op, params });
        return { ok: true, result: { ok: true, pageCount: 2, diagnostics: [] } };
      }
      return undefined;
    });
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
      joinProject: fakeJoinSession,
      projectReadyTimeoutMs: 100,
      // NO compileService → the browser fallback is wired.
    });
    const opened = await t.call("open_project", { project: "proj-1" });
    expect(opened.isError).not.toBe(true);
    const result = await t.call("compile", { project: "proj-1" });
    expect(result.isError).not.toBe(true);
    // The compile RPC went to the browser for the BOUND project.
    expect(calls).toEqual([{ op: "compile", params: { projectId: "proj-1" } }]);
    const payload = JSON.parse(result.content[0]!.text) as {
      status: string;
      source: string;
      ok: boolean;
      pageCount: number | null;
    };
    expect(payload.status).toBe("ok");
    expect(payload.source).toBe("browser");
    expect(payload.ok).toBe(true);
    expect(payload.pageCount).toBe(2);
  });

  it("open_project does NOT wire the browser compile when a loopback service is provided (loopback wins)", async () => {
    let browserCompileCalls = 0;
    const rpc = openProjectRpc((op) => {
      if (op === "compile") {
        browserCompileCalls += 1;
        return { ok: true, result: { ok: true, pageCount: 9, diagnostics: [] } };
      }
      return undefined;
    });
    const loopback = {
      check: async () => ({ ok: true, diagnostics: [], pageCount: 1, durationMs: 1 }),
    };
    const t = captureContentTools({
      rpc,
      configuredSyncUrl: CONFIGURED,
      controlRoom: CONTROL_ROOM,
      responseKey: RESPONSE_KEY,
      joinProject: fakeJoinSession,
      projectReadyTimeoutMs: 100,
      compileService: loopback,
    });
    await t.call("open_project", { project: "proj-1" });
    const result = await t.call("compile", { project: "proj-1" });
    const payload = JSON.parse(result.content[0]!.text) as { status: string; source: string; pageCount: number | null };
    expect(payload.status).toBe("ok");
    expect(payload.source).toBe("loopback");
    expect(payload.pageCount).toBe(1);
    // The loopback service answered — the browser RPC was never sent.
    expect(browserCompileCalls).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// buildBrowserCompiler (F9/F5) — the kernel-side seam that asks the browser to
// relay its live-preview diagnostics over the control RPC. PURE around the rpc.
// ---------------------------------------------------------------------------

describe("buildBrowserCompiler (F9/F5)", () => {
  it("relays the validated, control-char-escaped diagnostics on the happy path", async () => {
    const seen: Array<{ op: string; params: Record<string, unknown> }> = [];
    const rpc = async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
      seen.push({ op, params });
      return {
        ok: true,
        result: { ok: true, pageCount: 2, diagnostics: [{ severity: "warning", message: "x" }] },
      };
    };
    const compile = buildBrowserCompiler({ rpc, projectId: "proj-7" });
    const out = await compile();
    expect(seen).toEqual([{ op: "compile", params: { projectId: "proj-7" } }]);
    expect(out).toEqual({
      ok: true,
      pageCount: 2,
      diagnostics: [{ severity: "warning", message: "x" }],
    });
  });

  it("returns {error} when the rpc itself fails (refusal / timeout)", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: false, error: "timeout" });
    const out = await buildBrowserCompiler({ rpc, projectId: "proj-1" })();
    expect(out).toEqual({ error: "timeout" });
  });

  it("waits out a still-compiling preview, then returns the settled build", async () => {
    const answers: ControlRpcOutcome[] = [
      { ok: false, error: COMPILE_PENDING_REFUSAL },
      { ok: false, error: COMPILE_PENDING_REFUSAL },
      { ok: true, result: { ok: true, pageCount: 19, diagnostics: [] } },
    ];
    let calls = 0;
    const rpc = async (): Promise<ControlRpcOutcome> => answers[calls++]!;
    const out = await buildBrowserCompiler({ rpc, projectId: "proj-1", pendingRetryMs: 0 })();
    expect(out).toEqual({ ok: true, pageCount: 19, diagnostics: [] });
    expect(calls).toBe(3);
  });

  it("gives up on a preview that never settles with the honest pending line", async () => {
    let calls = 0;
    const rpc = async (): Promise<ControlRpcOutcome> => {
      calls++;
      return { ok: false, error: COMPILE_PENDING_REFUSAL, code: "compile_pending" };
    };
    const out = await buildBrowserCompiler({ rpc, projectId: "proj-1", pendingRetryMs: 0 })();
    expect(out).toEqual({ error: COMPILE_PENDING_REFUSAL, code: "compile_pending" });
    expect(calls).toBe(8);
  });

  it("does not retry any other refusal", async () => {
    let calls = 0;
    const rpc = async (): Promise<ControlRpcOutcome> => {
      calls++;
      return { ok: false, error: "the responder refused this request" };
    };
    await buildBrowserCompiler({ rpc, projectId: "proj-1", pendingRetryMs: 0 })();
    expect(calls).toBe(1);
  });

  it("returns a generic error when the browser result does not parse (missing diagnostics)", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: { ok: true, pageCount: 1 },
    });
    const out = await buildBrowserCompiler({ rpc, projectId: "proj-1" })();
    expect(out).toEqual({ error: "the browser returned an invalid compile result" });
  });

  it("slices a diagnostics array over the cap", async () => {
    const huge = Array.from({ length: CONTROL_TOOL_LIMITS.maxDiagnostics + 50 }, () => ({
      severity: "warning" as const,
      message: "noise",
    }));
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: { ok: false, pageCount: null, diagnostics: huge },
    });
    const out = await buildBrowserCompiler({ rpc, projectId: "proj-1" })();
    expect("error" in out!).toBe(false);
    if ("error" in out! || "unavailable" in out!) throw new Error("unexpected");
    expect(out.diagnostics).toHaveLength(CONTROL_TOOL_LIMITS.maxDiagnostics);
  });

  it("escapes embedded newlines / control chars in a diagnostic message", async () => {
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: {
        ok: false,
        pageCount: null,
        diagnostics: [{ severity: "error", message: "line one\nline two\tindented" }],
      },
    });
    const out = await buildBrowserCompiler({ rpc, projectId: "proj-1" })();
    if ("error" in out! || "unavailable" in out!) throw new Error("unexpected");
    expect(out.diagnostics[0]!.message).not.toContain("\n");
    expect(out.diagnostics[0]!.message).not.toContain("\t");
  });

  it("keeps the span and bounded, escaped hints", async () => {
    const span = { offset: 6, endOffset: 9, start: { line: 2, column: 1 }, end: { line: 2, column: 4 } };
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: {
        ok: false,
        pageCount: null,
        diagnostics: [{
          severity: "error",
          message: "boom",
          span: { ...span, text: "peer text" },
          hints: ["try\nthis", "x".repeat(600), "c", "d", "e"],
        }],
      },
    });
    expect(await buildBrowserCompiler({ rpc, projectId: "proj-1" })()).toStrictEqual({
      ok: false,
      pageCount: null,
      diagnostics: [{
        severity: "error",
        message: "boom",
        span,
        hints: ["try\\nthis", "x".repeat(512), "c", "d"],
      }],
    });
  });

  it("reads an older browser's answer, and drops a malformed span or hints without losing the diagnostic", async () => {
    const old = { severity: "error", message: "boom", path: "/main.typ" };
    const at = { line: 2, column: 1 };
    const malformed = [
      { ...old, span: { offset: 1.5, endOffset: 2, start: at, end: at } },
      { ...old, span: { offset: 1, endOffset: 2, start: { line: "2", column: 1 }, end: at } },
      { ...old, span: "2:1", hints: [1] },
    ];
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: { ok: false, pageCount: null, diagnostics: [old, ...malformed] },
    });
    expect(await buildBrowserCompiler({ rpc, projectId: "proj-1" })()).toStrictEqual({
      ok: false,
      pageCount: null,
      diagnostics: [old, old, old, old],
    });
  });
});

// ---------------------------------------------------------------------------
// export_compiled (A1) — the kernel side of the handshake.
// ---------------------------------------------------------------------------

import {
  registerExportDocumentTool,
  type ExportDocumentToolDeps,
} from "./control-tools.js";
import type { KernelBlobSession } from "./blob-session.js";
import type { ReceivedBlob } from "@galley/collab";

/** A capture server scoped to the export tool only. */
function captureExportTool(deps: ExportDocumentToolDeps): {
  exportCompiled: (args?: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
} {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const fakeServer = {
    registerTool: (name: string, _schema: unknown, cb: (args: Record<string, unknown>) => Promise<unknown>) => {
      tools.set(name, cb);
    },
  } as unknown as McpServer;
  registerExportDocumentTool(fakeServer, deps);
  return {
    exportCompiled: (args = {}) =>
      tools.get("export_document")!({ project: "p", ...args }) as Promise<{ content: { text: string }[]; isError?: boolean }>,
  };
}

/**
 * A fake KernelBlobSession for the export tool: an in-memory buffer keyed by
 * transferId, an `onBlob` fan-out, and the reservation bookkeeping the tool drives.
 * `deliver(transferId, blob)` simulates the browser's push landing.
 */
function fakeBlobSession(): KernelBlobSession & {
  deliver: (blob: ReceivedBlob) => void;
  reservations: () => string[];
  connected: () => boolean;
  bufferedIds: () => string[];
  hashBufferedHashes: () => string[];
} {
  const reserved = new Set<string>();
  const buffered = new Map<string, ReceivedBlob>(); // transferId → blob
  // F11: a real hash-keyed buffer so retainBlob / takeBlob / hasBlob behave like
  // the production session (export_compiled now retains the artifact for delivery=save).
  const hashBuffer = new Map<string, ReceivedBlob>(); // hash → blob
  const subs = new Set<(b: ReceivedBlob) => void>();
  let connected = false;
  const session = {
    putBlob: async () => ({ hash: "", size: 0 }),
    expect: () => true,
    unexpect: () => {},
    expectTransfer: (transferId: string) => {
      reserved.add(transferId);
      return true;
    },
    unexpectTransfer: (transferId: string) => {
      // Mirror the real session: withdrawing a reservation DRAINS any delivered
      // candidate (no orphan) and frees the reservation (rd-A1 §4).
      reserved.delete(transferId);
      buffered.delete(transferId);
    },
    takeBlobByTransfer: (transferId: string) => {
      const b = buffered.get(transferId);
      if (b) buffered.delete(transferId);
      return b;
    },
    // Faithful mirror of the real candidate/promote loop (rd-A1 §2): a MATCH
    // resolves (left buffered for the caller to take); a MISMATCH is discarded and
    // the wait continues until the deadline; the reservation is NOT touched here.
    awaitMatchingCandidate: (
      transferId: string,
      match: (b: ReceivedBlob) => boolean,
      timeoutMs: number,
    ): Promise<ReceivedBlob | undefined> =>
      new Promise((resolve) => {
        let settled = false;
        let off: (() => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (v: ReceivedBlob | undefined): void => {
          if (settled) return;
          settled = true;
          off?.();
          if (timer !== undefined) clearTimeout(timer);
          resolve(v);
        };
        const consider = (b: ReceivedBlob): void => {
          if (match(b)) {
            finish(b);
            return;
          }
          if (buffered.get(transferId) === b) buffered.delete(transferId);
        };
        const sub = (b: ReceivedBlob): void => {
          if (b.transferId === transferId) consider(b);
        };
        subs.add(sub);
        off = () => subs.delete(sub);
        timer = setTimeout(() => finish(undefined), timeoutMs);
        const already = buffered.get(transferId);
        if (already !== undefined) consider(already);
      }),
    onBlob: (cb: (b: ReceivedBlob) => void) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    takeBlob: (hash: string) => {
      const b = hashBuffer.get(hash);
      if (b) hashBuffer.delete(hash);
      return b;
    },
    retainBlob: (blob: ReceivedBlob) => {
      if (hashBuffer.has(blob.hash)) return true;
      hashBuffer.set(blob.hash, blob);
      return true;
    },
    hasBlob: (hash: string) => hashBuffer.has(hash),
    bufferedCount: 0,
    enabled: connected,
    connect: () => {
      connected = true;
    },
    destroy: () => {},
    deliver: (blob: ReceivedBlob) => {
      buffered.set(blob.transferId!, blob);
      for (const cb of [...subs]) cb(blob);
    },
    reservations: () => [...reserved],
    connected: () => connected,
    bufferedIds: () => [...buffered.keys()],
    hashBufferedHashes: () => [...hashBuffer.keys()],
  };
  return session as unknown as KernelBlobSession & {
    deliver: (blob: ReceivedBlob) => void;
    reservations: () => string[];
    connected: () => boolean;
    bufferedIds: () => string[];
    hashBufferedHashes: () => string[];
  };
}

describe("export_document artifact (A1) — the kernel both-must-match handshake", () => {
  const MINT = "deadbeefdeadbeefdeadbeefdeadbeef";
  const HASH = "a".repeat(64);

  it("SUCCEEDS when the signed descriptor and the received blob match", async () => {
    const blob = fakeBlobSession();
    const rpc = async (op: string, params: Record<string, unknown>): Promise<ControlRpcOutcome> => {
      expect(op).toBe("export_compiled");
      expect(params["projectId"]).toBe("p");
      expect(params["transferId"]).toBe(MINT);
      // Simulate the browser pushing the bytes under the SAME transferId BEFORE it
      // returns the descriptor (the reservation is already live).
      blob.deliver({ bytes: new Uint8Array([1, 2, 3]), hash: HASH, size: 3, mime: "application/pdf", transferId: MINT });
      return { ok: true, result: { transferId: MINT, hash: HASH, size: 3, mime: "application/pdf" } };
    };
    const resolved: string[] = [];
    const { exportCompiled } = captureExportTool({
      rpc,
      blob: (project) => {
        resolved.push(project);
        return blob;
      },
      mintTransferId: () => MINT,
    });
    const res = await exportCompiled();
    expect(blob.connected()).toBe(true);
    expect(resolved).toEqual(["p"]);
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(res.content[0]!.text);
    expect(out).toMatchObject({ status: "exported", hash: HASH, size: 3, mime: "application/pdf" });
    // Success leaves NO orphan + NO live reservation.
    expect(blob.bufferedIds()).toEqual([]);
    expect(blob.reservations()).toEqual([]);
  });

  it("DISCARDS a wrong-hash candidate, keeps waiting, and FAILS CLOSED at the deadline if no match arrives", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => {
      // A forged candidate whose hash does NOT match the signed descriptor.
      blob.deliver({ bytes: new Uint8Array([9]), hash: "b".repeat(64), size: 1, mime: "application/pdf", transferId: MINT });
      return { ok: true, result: { transferId: MINT, hash: HASH, size: 3, mime: "application/pdf" } };
    };
    const { exportCompiled } = captureExportTool({
      rpc,
      blob: () => blob,
      mintTransferId: () => MINT,
      timeoutMs: 30,
    });
    const res = await exportCompiled();
    expect(res.isError).toBe(true);
    // No matching candidate by the deadline → the deadline message (not a final
    // mismatch); the forged candidate was discarded along the way.
    expect(res.content[0]!.text).toMatch(/not received within the deadline/);
    // No orphan + the reservation freed.
    expect(blob.bufferedIds()).toEqual([]);
    expect(blob.reservations()).toEqual([]);
  });

  it("FAILS CLOSED + releases the reservation on an RPC refusal", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => ({ ok: false, error: "consent-required" });
    const { exportCompiled } = captureExportTool({ rpc, blob: () => blob, mintTransferId: () => MINT });
    const res = await exportCompiled();
    expect(res.isError).toBe(true);
    expect(blob.reservations()).toEqual([]); // released
  });

  it("FAILS CLOSED + releases the reservation on a timeout (no blob arrives)", async () => {
    const blob = fakeBlobSession();
    // The RPC resolves with a valid descriptor but the bytes never arrive.
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: { transferId: MINT, hash: HASH, size: 3, mime: "application/pdf" },
    });
    const { exportCompiled } = captureExportTool({
      rpc,
      blob: () => blob,
      mintTransferId: () => MINT,
      timeoutMs: 30,
    });
    const res = await exportCompiled();
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/not received within the deadline/);
    expect(blob.reservations()).toEqual([]); // released
  });

  it("REFUSES a responder that echoes a DIFFERENT transferId", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: { transferId: "other-id", hash: HASH, size: 3, mime: "application/pdf" },
    });
    const { exportCompiled } = captureExportTool({ rpc, blob: () => blob, mintTransferId: () => MINT });
    const res = await exportCompiled();
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/different transfer/);
    expect(blob.reservations()).toEqual([]);
  });

  it("DISCARDS a wrong-mime candidate and fails closed at the deadline (rd-A1 §6)", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => {
      // The bytes arrive with a DIFFERENT mime than the signed descriptor declared.
      blob.deliver({ bytes: new Uint8Array([1, 2, 3]), hash: HASH, size: 3, mime: "text/plain", transferId: MINT });
      return { ok: true, result: { transferId: MINT, hash: HASH, size: 3, mime: "application/pdf" } };
    };
    const { exportCompiled } = captureExportTool({
      rpc,
      blob: () => blob,
      mintTransferId: () => MINT,
      timeoutMs: 30,
    });
    const res = await exportCompiled();
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/not received within the deadline/);
    expect(blob.bufferedIds()).toEqual([]); // discarded, no orphan
  });

  it("DELIVERED-then-RPC-FAILS leaves NO orphan (rd-A1 §4)", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => {
      // A (forged) candidate is already buffered BEFORE the RPC refuses.
      blob.deliver({ bytes: new Uint8Array([5]), hash: HASH, size: 1, mime: "application/pdf", transferId: MINT });
      return { ok: false, error: "declined" };
    };
    const { exportCompiled } = captureExportTool({ rpc, blob: () => blob, mintTransferId: () => MINT });
    const res = await exportCompiled();
    expect(res.isError).toBe(true);
    // The buffered candidate is drained on the failure exit — no orphan, no reservation.
    expect(blob.bufferedIds()).toEqual([]);
    expect(blob.reservations()).toEqual([]);
  });

  it("rejects a non-application/pdf descriptor mime (schema literal)", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => ({
      ok: true,
      result: { transferId: MINT, hash: HASH, size: 3, mime: "text/plain" },
    });
    const { exportCompiled } = captureExportTool({ rpc, blob: () => blob, mintTransferId: () => MINT });
    const res = await exportCompiled();
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/invalid response/);
    expect(blob.reservations()).toEqual([]);
  });

  it("PROMOTES the real candidate after a forged early one (candidate loop, rd-A1 §2)", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => {
      // A 3rd peer's FORGED candidate lands FIRST (wrong hash) …
      blob.deliver({ bytes: new Uint8Array([9]), hash: "b".repeat(64), size: 1, mime: "application/pdf", transferId: MINT });
      // … then the REAL browser's candidate matching the descriptor arrives.
      blob.deliver({ bytes: new Uint8Array([1, 2, 3]), hash: HASH, size: 3, mime: "application/pdf", transferId: MINT });
      return { ok: true, result: { transferId: MINT, hash: HASH, size: 3, mime: "application/pdf" } };
    };
    const { exportCompiled } = captureExportTool({ rpc, blob: () => blob, mintTransferId: () => MINT });
    const res = await exportCompiled();
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ status: "exported", hash: HASH, size: 3 });
    expect(blob.bufferedIds()).toEqual([]); // promoted (taken) + reservation withdrawn
    expect(blob.reservations()).toEqual([]);
  });

  it("PROMOTES the real candidate arriving LATE, after several forged ones, before the deadline", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => {
      // Several forged candidates trickle in; the wait must keep the reservation live.
      blob.deliver({ bytes: new Uint8Array([1]), hash: "c".repeat(64), size: 1, mime: "application/pdf", transferId: MINT });
      blob.deliver({ bytes: new Uint8Array([2]), hash: "d".repeat(64), size: 1, mime: "application/pdf", transferId: MINT });
      // The real one arrives ~10ms later (well inside the 200ms budget).
      setTimeout(
        () => blob.deliver({ bytes: new Uint8Array([1, 2, 3]), hash: HASH, size: 3, mime: "application/pdf", transferId: MINT }),
        10,
      );
      return { ok: true, result: { transferId: MINT, hash: HASH, size: 3, mime: "application/pdf" } };
    };
    const { exportCompiled } = captureExportTool({
      rpc,
      blob: () => blob,
      mintTransferId: () => MINT,
      timeoutMs: 200,
    });
    const res = await exportCompiled();
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({ status: "exported", hash: HASH });
    expect(blob.reservations()).toEqual([]);
  });

  it("uses one SDK tool for verified artifact delivery and one-shot local saving", async () => {
    const server = new McpServer({ name: "test", version: "1" });
    const blob = fakeBlobSession();
    const folder = await mkdtemp(join(tmpdir(), "accapo-export-"));
    const destPath = join(folder, "out.pdf");
    let requests = 0;
    registerExportDocumentTool(server, {
      blob: () => blob, mintTransferId: () => MINT,
      rpc: async () => {
        requests++;
        blob.deliver({ bytes: new Uint8Array([1]), hash: HASH, size: 1, mime: "application/pdf", transferId: MINT });
        return { ok: true, result: { transferId: MINT, hash: HASH, size: 1, mime: "application/pdf" } };
      },
    });
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = (args = {}) => client.callTool({ name: "export_document", arguments: { project: "p", ...args } });
    try {
      expect((await client.listTools()).tools.map(t => t.name)).toEqual(["export_document"]);
      expect((await call({ delivery: "embedded" })).isError).toBe(true);
      expect((await call({ delivery: "save" })).isError).toBe(true);
      expect((await call()).structuredContent).toMatchObject({ status: "exported", hash: HASH });
      const save = { delivery: "save", hash: HASH, destPath };
      expect((await call(save)).structuredContent).toMatchObject({ status: "saved" });
      expect((await call(save)).isError).toBe(true);
      expect([...(await readFile(destPath))]).toEqual([1]);
      expect(requests).toBe(1);
    } finally {
      await client.close();
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("does not claim success when a verified artifact cannot be held", async () => {
    const blob = fakeBlobSession();
    blob.retainBlob = () => false;
    const { exportCompiled } = captureExportTool({
      blob: () => blob, mintTransferId: () => MINT,
      rpc: async () => {
        blob.deliver({ bytes: new Uint8Array([1]), hash: HASH, size: 1, mime: "application/pdf", transferId: MINT });
        return { ok: true, result: { transferId: MINT, hash: HASH, size: 1, mime: "application/pdf" } };
      },
    });
    expect((await exportCompiled()).isError).toBe(true);
    expect(blob.reservations()).toEqual([]);
    expect(blob.bufferedIds()).toEqual([]);
  });

  it("RETAINS the artifact in the hash-keyed buffer for delivery=save", async () => {
    const blob = fakeBlobSession();
    const rpc = async (): Promise<ControlRpcOutcome> => {
      blob.deliver({ bytes: new Uint8Array([1, 2, 3]), hash: HASH, size: 3, mime: "application/pdf", transferId: MINT });
      return { ok: true, result: { transferId: MINT, hash: HASH, size: 3, mime: "application/pdf" } };
    };
    const { exportCompiled } = captureExportTool({ rpc, blob: () => blob, mintTransferId: () => MINT });
    const res = await exportCompiled();
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(res.content[0]!.text);
    expect(out.note).toMatch(/delivery='save'/);
    // The bytes are pinned in the hash-keyed buffer, ready for delivery=save.
    expect(blob.hasBlob(HASH)).toBe(true);
    expect(blob.hashBufferedHashes()).toEqual([HASH]);
  });
});

// ---------------------------------------------------------------------------
// delivery=save (F11) — write held artifact bytes to local disk.
// ---------------------------------------------------------------------------

import { SAVE_ARTIFACT_MAX_PATH_CHARS } from "./version-export.js";

function captureSaveArtifactTool(deps: {
  blob: () => KernelBlobSession | undefined;
  writeFile?: NonNullable<ExportDocumentToolDeps["writeFile"]>;
}) {
  const t = captureExportTool({
    rpc: async () => { throw Error("Saving an existing artifact must not recompile"); },
    blob: project => project === "p" && deps.blob() || {
      refusal: { isError: true, content: [{ type: "text", text: "No attached project" }] },
    },
    ...(deps.writeFile ? { writeFile: deps.writeFile } : {}),
  });
  return {
    saveArtifact: (args: { hash: string; destPath: string; project?: string; delivery?: string }) =>
      t.exportCompiled({ delivery: "save", ...args }),
  };
}

/**
 * A fake KernelBlobSession with a REAL hash-keyed buffer (retainBlob/takeBlob/
 * hasBlob), mirroring the production session's hash path — enough for delivery=save
 * which only touches that path. The transfer/expect surface is inert here.
 */
function fakeHashBlobSession(): KernelBlobSession & {
  seed: (blob: ReceivedBlob) => void;
} {
  const hashBuffer = new Map<string, ReceivedBlob>();
  const session = {
    putBlob: async () => ({ hash: "", size: 0 }),
    expect: () => true,
    unexpect: () => {},
    expectTransfer: () => true,
    unexpectTransfer: () => {},
    takeBlobByTransfer: () => undefined,
    awaitMatchingCandidate: async () => undefined,
    onBlob: () => () => {},
    takeBlob: (hash: string) => {
      const b = hashBuffer.get(hash);
      if (b) hashBuffer.delete(hash);
      return b;
    },
    retainBlob: (blob: ReceivedBlob) => {
      if (hashBuffer.has(blob.hash)) return true;
      hashBuffer.set(blob.hash, blob);
      return true;
    },
    hasBlob: (hash: string) => hashBuffer.has(hash),
    bufferedCount: 0,
    enabled: true,
    connect: () => {},
    destroy: () => {},
    seed: (blob: ReceivedBlob) => hashBuffer.set(blob.hash, blob),
  };
  return session as unknown as KernelBlobSession & { seed: (blob: ReceivedBlob) => void };
}

describe("export_document save (F11) — write held artifact bytes to local disk", () => {
  const HASH = "c".repeat(64);
  let folder: string;
  let DEST: string;
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "accapo-export-"));
    DEST = join(folder, "galley-export.pdf");
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));
  const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // "%PDF"

  const heldBlob = (): ReceivedBlob => ({ bytes: BYTES, hash: HASH, size: BYTES.length, mime: "application/pdf" });

  it("SAVES the held bytes to destPath and CONSUMES the hold", async () => {
    const blob = fakeHashBlobSession();
    blob.seed(heldBlob());
    const { saveArtifact } = captureSaveArtifactTool({ blob: () => blob });

    const res = await saveArtifact({ hash: HASH, destPath: DEST });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text)).toEqual({ status: "saved", path: DEST, size: BYTES.length });
    expect(new Uint8Array(await readFile(DEST))).toEqual(BYTES);

    // The hold is CONSUMED — a second save with the same hash fails closed.
    const second = await saveArtifact({ hash: HASH, destPath: DEST });
    expect(second.isError).toBe(true);
    expect(second.content[0]!.text).toMatch(/Run export_document/);
  });

  it("FAILS CLOSED before a blob session is attached and never writes", async () => {
    let wrote = false;
    const { saveArtifact } = captureSaveArtifactTool({
      blob: () => undefined,
      writeFile: async () => { wrote = true; },
    });
    const res = await saveArtifact({ hash: HASH, destPath: DEST });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/No attached project/);
    expect(wrote).toBe(false);
  });

  it("FAILS CLOSED on an unknown hash and never writes", async () => {
    const blob = fakeHashBlobSession(); // nothing seeded
    let wrote = false;
    const writeFile = async (): Promise<void> => {
      wrote = true;
    };
    const { saveArtifact } = captureSaveArtifactTool({ blob: () => blob, writeFile });

    const res = await saveArtifact({ hash: HASH, destPath: DEST });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/Run export_document/);
    expect(wrote).toBe(false);
  });

  it("names why a save failed, leaves no partial file and keeps the PDF for a retry", async () => {
    const blob = fakeHashBlobSession();
    blob.seed(heldBlob());
    let diskFull = true;
    const { saveArtifact } = captureSaveArtifactTool({
      blob: () => blob,
      writeFile: async (file, data) => {
        if (!diskFull) return file.writeFile(data);
        await file.writeFile(data.subarray(0, 2));
        throw Object.assign(new Error("ENOSPC: private detail"), { code: "ENOSPC" });
      },
    });
    const destPath = join(folder, "retry.pdf");
    const existing = join(folder, "taken.pdf");
    await writeFile(existing, "keep");
    for (const [path, reason] of [
      ["reports/retry.pdf", /absolute path/],
      ["~/retry.pdf", /absolute path/],
      [join(folder, "missing", "retry.pdf"), /could not write .*folder of destPath does not exist/],
      [existing, /could not write .*already exists/],
      [destPath, /could not write .*disk is full/],
    ] as const) {
      const failed = await saveArtifact({ hash: HASH, destPath: path });
      expect(failed.isError).toBe(true);
      expect(failed.content[0]!.text).toMatch(reason);
      expect(failed.content[0]!.text).not.toContain("private detail");
      expect(blob.hasBlob(HASH)).toBe(true);
    }
    expect(await readdir(folder)).not.toContain("retry.pdf");
    expect(await readFile(existing, "utf8")).toBe("keep");

    diskFull = false;
    expect((await saveArtifact({ hash: HASH, destPath })).isError).toBeFalsy();
    expect(new Uint8Array(await readFile(destPath))).toEqual(BYTES);
  });

  it("requires a matching project, explicit save delivery and a new PDF destination", async () => {
    const folder = await mkdtemp(join(tmpdir(), "accapo-export-"));
    try {
      const blob = fakeHashBlobSession();
      blob.seed(heldBlob());
      const { saveArtifact } = captureSaveArtifactTool({ blob: () => blob });
      const destPath = join(folder, "existing.pdf");
      await writeFile(destPath, "keep");
      for (const other of [{ project: "wrong" }, { delivery: "artifact" }, { destPath: join(folder, "out.txt") }, {}]) {
        const response = await saveArtifact({ hash: HASH, destPath, ...other });
        expect(response.isError).toBe(true);
        expect(blob.hasBlob(HASH)).toBe(true);
      }
      expect(await readFile(destPath, "utf8")).toBe("keep");
      const next = join(folder, "out.pdf");
      expect((await saveArtifact({ hash: HASH, destPath: next })).isError).toBeFalsy();
      expect(new Uint8Array(await readFile(next))).toEqual(BYTES);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("exports SAVE_ARTIFACT_MAX_PATH_CHARS as a sane cap", () => {
    expect(SAVE_ARTIFACT_MAX_PATH_CHARS).toBe(4096);
  });
});

describe("paired pages and configured read limits", () => {
  function paired(rpc: ControlToolDeps["rpc"], readLimits?: ControlToolDeps["readLimits"]) {
    return captureContentTools({
      rpc, configuredSyncUrl: CONFIGURED, controlRoom: CONTROL_ROOM, responseKey: RESPONSE_KEY,
      ...(readLimits ? { readLimits } : {}),
    });
  }

  it.each(["list_projects", "list_versions"])("continues %s without repeating page one", async (op) => {
    const t = paired(async (_, params) => {
      const offset = params["offset"];
      const row = { id: String(offset), projectId: String(offset), name: "row", private: true };
      return { ok: true, result: { items: [row], ...(offset === 0 ? { nextOffset: 1 } : {}) } };
    });
    const first = await t.call(op, { project: "proj-1" });
    expect(JSON.parse(first.content[0]!.text)).toMatchObject({ truncated: true, nextCursor: "1" });
    expect(first.content[0]!.text).not.toContain("private");
    const second = await t.call(op, { project: "proj-1", cursor: "1" });
    expect(JSON.parse(second.content[0]!.text)).toMatchObject({
      truncated: false, ...(op === "list_projects" ? { projects: [{ projectId: "1" }] } : { versions: [{ id: "1" }] }),
    });
  });

  it("flags a full legacy page without inventing a continuation", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ projectId: String(i), name: "p" }));
    const t = paired(async () => ({ ok: true, result: rows }));
    const first = JSON.parse((await t.call("list_projects", {})).content[0]!.text);
    expect(first).toMatchObject({ truncated: true, note: expect.stringContaining("Update") });
    expect(first).not.toHaveProperty("nextCursor");
    expect((await t.call("list_projects", { cursor: "200" })).isError).toBe(true);
  });

  it("accepts exact UTF-8 reads and refuses over-budget or truncated responses", async () => {
    const read = (result: unknown, maxFileBytes?: number) => paired(
      async () => ({ ok: true, result }), maxFileBytes ? { maxFileBytes } : {},
    ).call("read_file", { project: "p", path: "/main.typ" });
    const exact = await read({ rawText: "éé" }, 4);
    expect(exact.content[0]!.text).toBe("éé");
    expect((await read({ rawText: "éé" }, 3)).isError).toBe(true);
    expect((await read({ status: "file_too_large" })).isError).toBe(true);
    expect((await read({ text: "1| hi" }, 10)).isError).toBe(true);
    expect((await read({ text: "1| hi\n… (tool result truncated) …" })).isError).toBe(true);
    expect((await read({ text: "1| hi\n… truncated: showing the first 24000 of 25000 characters …" })).isError).toBe(true);
  });

  it("validates browser continuation and applies lowered limits on granted reads", async () => {
    const readLimits = { maxListEntries: 1, maxFileBytes: 3, defaultContextChars: READ_LIMITS.minContextChars };
    const t = paired(async (op, params) => {
      if (op === "list_projects") return { ok: true, result: { items: [] } };
      if (op === "read_file") return { ok: true, result: { text: "éé" } };
      expect(params["limit"]).toBe(1);
      return { ok: true, result: { items: [{ path: "/main.typ" }], nextOffset: 1 } };
    }, readLimits);
    const info = await t.call("list_projects", {});
    expect(JSON.parse(info.content[0]!.text).capabilities.readLimits).toEqual(readLimits);
    const first = await t.call("list_files", { project: "p" });
    expect(JSON.parse(first.content[0]!.text)).toEqual({ files: [{ path: "/main.typ" }], truncated: true, nextCursor: "1" });
    expect((await t.call("list_files", { project: "p", cursor: "1" })).isError).toBe(true);
    expect((await t.call("read_file", { project: "p", path: "/main.typ" })).isError).toBe(true);
    const old = paired(okRpc(), readLimits);
    expect((await old.call("list_files", { project: "p" })).isError).toBe(true);
  });
});
