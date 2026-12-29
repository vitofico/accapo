import { createLocalServer } from "./local-server.js";
import { envelope } from "./catalog.js";
import { jsonResult } from "./read-tools.js";
import { describe, it, expect, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CollabProject } from "@galley/collab";
import type { Author } from "@galley/shared";
import { createToolSurface } from "./surface.js";
import { registerHostedTools } from "./hosted/tools.js";

const shared = [
  "get_capabilities",
  "list_projects",
  "get_project",
  "list_files",
  "read_file",
  "search_project",
  "get_context",
  "semantic_search",
  "list_bibliography",
  "check_document",
  "get_proposal",
  "propose_changes",
  "import_files",
];
const compiled = ["compile", "preview_changes"];
const extra = ["list_versions", "get_version", "export_document"];

type Schema = Record<string, unknown>;

/** The input schema without its prose: names, types, bounds and required-ness only. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "description" && key !== "title")
      .map(([key, inner]) => [key, shape(inner)]),
  );
}

async function inputSchemas(server: McpServer): Promise<Map<string, Schema>> {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "parity", version: "0.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  const { tools } = await client.listTools();
  // Without these a client treats a read as a possible deletion and asks each time.
  expect(tools.filter((t) => !t.annotations).map((t) => t.name)).toEqual([]);
  const result = await client.callTool({
    name: "get_capabilities",
    arguments: {},
  });
  const payload = JSON.parse((result.content as { text: string }[])[0]!.text);
  expect(payload).toMatchObject({
    ok: true,
    data: { contractVersion: 2, tools: tools.map((t) => t.name).sort() },
    meta: { contractVersion: 2, nextCursor: null, truncated: false },
    warnings: [],
  });
  await client.close();
  return new Map(tools.map((t) => [t.name, shape(t.inputSchema) as Schema]));
}

const never = (): never => {
  throw new Error("listing tools must not call a dependency");
};

async function hosted(full = true): Promise<Map<string, Schema>> {
  const server = new McpServer({ name: "hosted", version: "0.0.0" });
  registerHostedTools(server, {
    listProjects: never,
    withProject: never,
    ...(full && {
      compileService: { check: never, export: never },
      history: { relay: { list: never, read: never } },
      stillAuthorized: never,
    }),
  });
  return inputSchemas(server);
}

async function localRoomMode(full = true): Promise<Map<string, Schema>> {
  const project = new CollabProject();
  const author: Author = { kind: "agent", runId: "mcp" };
  return inputSchemas(
    createLocalServer({mode:"room",
      surface: createToolSurface(project, "/main.typ", author),
      ...(full && { compileService: { check: never } }),
    }),
  );
}

async function localControlMode(): Promise<Map<string, Schema>> {
  const server = createLocalServer({mode:"paired",
    rpc: never,
    configuredSyncUrl: "ws://localhost:1234",
    controlRoom: "control-room",
    responseKey: new Uint8Array(32),
  });
  return inputSchemas(server);
}

/** `propose_changes` op variants, keyed by their `kind`. */
function opKinds(schema: Schema): Map<string, unknown> {
  const ops = (schema["properties"] as Record<string, Schema>)["ops"]!;
  const items = ops["items"] as Schema;
  const variants = (items["oneOf"] ?? items["anyOf"]) as Schema[];
  return new Map(
    variants.map((v) => [
      (v["properties"] as Record<string, Schema>)["kind"]!["const"] as string,
      v,
    ]),
  );
}

describe("contract v2 discovery", () => {
  it("moves paging and warnings into the shared envelope without duplicating payloads", () => {
    const result = envelope(
      jsonResult({ entries: [], warnings: ["incomplete"], nextCursor: "12" }),
    );
    expect(result.content).toHaveLength(1);
    expect(result.structuredContent).toBeUndefined();
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({
      ok: true,
      data: { entries: [] },
      warnings: ["incomplete"],
      meta: { contractVersion: 2, truncated: true, nextCursor: "12" },
    });
  });
  it.each([
    { moreMatchesInWindow: true },
    { warningsTruncated: true },
    { files: [{ truncated: true }] },
    { selectionTruncated: true },
  ])("reports partial results without a continuation token for %j", (data) => {
    const wire = envelope(jsonResult(data));
    expect(
      JSON.parse((wire.content[0] as { text: string }).text).meta,
    ).toMatchObject({ truncated: true, nextCursor: null });
  });
  it("provides safe recovery for ambiguous publication and permanent size limits", () => {
    for (const [code, hint] of [
      ["unconfirmed", "History"],
      ["too_large", "Reduce"],
      ["consent_required", "grant"],
    ] as const) {
      const wire = envelope(jsonResult({ status: code }));
      expect(wire.isError).toBe(true);
      expect(
        JSON.parse((wire.content[0] as { text: string }).text).error,
      ).toMatchObject({
        code,
        retryable: false,
        recovery: expect.stringContaining(hint),
      });
    }
  });
  it("filters absent services and publishes the same inventory it reports", async () => {
    const [empty, room, minimal, full, host, paired] = await Promise.all([
      inputSchemas(createLocalServer({mode:"unconfigured"})),
      localRoomMode(false),
      hosted(false),
      localRoomMode(),
      hosted(),
      localControlMode(),
    ]);
    expect([...empty.keys()]).toEqual(["get_capabilities"]);
    for (const set of [room, minimal])
      expect([...set.keys()].sort()).toEqual([...shared].sort());
    expect([...full.keys()].sort()).toEqual([...shared, ...compiled].sort());
    expect([...host.keys()].sort()).toEqual(
      [...shared, ...compiled, ...extra].sort(),
    );
    expect([...paired.keys()].sort()).toEqual(
      [
        ...shared,
        ...compiled,
        ...extra,
        "open_project",
        "create_project",
        "request_restore",
      ].sort(),
    );
    for (const name of [...shared, ...compiled]) {
      expect(full.get(name), name).toEqual(host.get(name));
      if (name !== "propose_changes")
        expect(paired.get(name), name).toEqual(host.get(name));
    }
    for (const name of ["list_versions", "get_version"])
      expect(paired.get(name), name).toEqual(host.get(name));
    const remote = host.get("propose_changes")!,
      local = paired.get("propose_changes")!;
    const props = (s: Schema) => s.properties as Schema;
    expect({ ...local, properties: { ...props(local), ops: null } }).toEqual({
      ...remote,
      properties: { ...props(remote), ops: null },
    });
    const ours = opKinds(local),
      theirs = opKinds(remote);
    for (const [kind, variant] of theirs)
      expect(ours.get(kind)).toEqual(variant);
    expect([...ours.keys()].filter((k) => !theirs.has(k)).sort()).toEqual([
      "create-binary",
      "create-binary-path",
    ]);
  });
  it("keeps document text opaque and distinguishes a failed build from a failed tool", async () => {
    const project = new CollabProject();
    const author: Author = { kind: "agent", runId: "mcp" };
    const source = '{"status":"failed","warnings":["fake"],"nextCursor":"1"}';
    project.create("/main.typ", source, author);
    const server = createLocalServer({mode:"room",
      surface: createToolSurface(project, "/main.typ", author),
      compileService: {
        check: async () => ({
          ok: false,
          diagnostics: [],
          durationMs: 1,
          pageCount: 0,
        }),
      },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "wire", version: "2" });
    await Promise.all([server.connect(b), client.connect(a)]);
    async function call(name: string, args: Record<string, string> = {}) {
      const result = await client.callTool({
        name,
        arguments: { project: "current", ...args },
      });
      const payload = JSON.parse(
        (result.content as { text: string }[])[0]!.text,
      );
      expect(Boolean(result.isError)).toBe(!payload.ok);
      return payload;
    }
    try {
      const invalid = await client.callTool({
        name: "read_file",
        arguments: { project: "current" },
      });
      expect(invalid.isError).toBe(true);
      expect((invalid.content as { text: string }[])[0]!.text).toMatch(
        /invalid|validation/i,
      );
      expect(await call("get_project")).toMatchObject({
        ok: true,
        data: { projectId: "current", mainFile: "/main.typ" },
      });
      expect(await call("read_file", { path: "/main.typ" })).toEqual({
        ok: true,
        data: { text: source },
        warnings: [],
        meta: { contractVersion: 2, truncated: false, nextCursor: null },
      });
      expect(await call("compile")).toMatchObject({
        ok: true,
        data: { ok: false, status: "ok" },
      });
      expect(await call("get_project", { project: "other" })).toMatchObject({
        ok: false,
        error: {
          code: "project_unavailable",
          retryable: false,
          recovery: expect.stringContaining("list_projects"),
        },
      });
    } finally {
      await client.close();
      project.destroy();
    }
  });
});

it("logs a crashed tool by name and error class only", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const server = createLocalServer({mode:"paired",
    rpc: async () => { throw new TypeError("room share-secret of /Users/someone"); },
    configuredSyncUrl: "ws://localhost:1234",
    controlRoom: "control-room",
    responseKey: new Uint8Array(32),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "crash", version: "0.0.0" });
  try {
    await Promise.all([server.connect(a), client.connect(b)]);
    expect((await client.callTool({ name: "list_projects", arguments: {} })).isError).toBe(true);
    expect(log.mock.calls).toEqual([["galley mcp: list_projects failed unexpectedly (TypeError)"]]);
  } finally {
    await client.close();
    log.mockRestore();
  }
});
