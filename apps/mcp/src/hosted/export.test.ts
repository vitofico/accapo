import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { CollabProject } from "@galley/collab";
import {
  createHttpCompileService,
  MAX_EXPORT_PDF_BYTES,
} from "../compile-client.js";
import { createConnectorApp } from "./app.js";
import { registerHostedExport } from "./export.js";
import type { HostedToolDeps } from "./tools.js";

const author = { kind: "human", userId: "owner" } as const;
const grant = {
  projectId: "p",
  roomId: "private-room",
  reviewMode: "ask",
  connectedAtMs: 1,
} as const;
const pdf = Buffer.from("%PDF-1.7\nfixture\n%%EOF\n");
const dispose: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of dispose.splice(0)) await stop();
});

async function fixture() {
  const replica = new CollabProject();
  replica.create("/main.typ", "= Hosted export\n\nMath $x^2$.", author);
  const generate = vi.fn(async (): Promise<Uint8Array | null> => pdf);
  const deps: HostedToolDeps = {
    listProjects: async () => [grant],
    withProject: async (room, fn) => {
      expect(room).toBe(grant.roomId);
      return fn(replica);
    },
    compileService: {
      check: async () => {
        throw Error("unexpected check");
      },
      export: generate,
    },
    stillAuthorized: async () => true,
  };
  const server = new McpServer({ name: "test", version: "1" });
  registerHostedExport(server, deps);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  dispose.push(async () => {
    await client.close();
    replica.destroy();
  });
  const call = async () => {
    const response = await client.callTool({
      name: "export_document",
      arguments: { project: "p" },
    });
    expect(response.isError).toBeFalsy();
    const [metadata, attachment] = response.content as [
      { text: string },
      { type: string; resource: { blob: string; uri: string } }?,
    ];
    const info = JSON.parse(metadata.text);
    if (info.status !== "exported") {
      expect(attachment).toBeUndefined();
      // Every refusal says what to do next, not only its code.
      expect(info.message).toMatch(/Call |Ask |Export again|Use the browser/);
    }
    return { info, attachment };
  };
  return { deps, replica, call, generate, client };
}

// Dynamic imports keep the compile app outside the MCP TypeScript rootDir.
// Staging fonts follows apps/compile's engine integration test convention.
const hasFonts = existsSync(
  fileURLToPath(
    new URL(
      "../../../web/public/fonts/LibertinusSerif-Regular.otf",
      import.meta.url,
    ),
  ),
);
it.runIf(hasFonts)(
  "returns an actual Typst PDF through the compile service and MCP transport",
  async () => {
    const engineModule = "../../../compile/src/engine.js";
    const serviceModule = "../../../compile/src/index.js";
    const { createNodeEngine } = await import(engineModule);
    const { createCompileApp } = await import(serviceModule);
    const app = createCompileApp({ backend: await createNodeEngine() });
    const service = createHttpCompileService(
      "http://compile",
      async (url, init) => {
        expect(JSON.parse(init.body).op).toBe("export");
        expect(init.redirect).toBe("error");
        return app.request(url, init);
      },
    );
    const replica = new CollabProject();
    replica.create("/main.typ", "= Hosted export\n\nMath $x^2$.", author);
    dispose.push(async () => replica.destroy());
    const authenticate = vi.fn(async () => ({
      userId: "owner",
      tokenId: "test",
    }));
    const connector = createConnectorApp({
      authenticate,
      compileService: service,
      listProjects: async () => [grant],
      withProject: async (_room, run) => run(replica),
    });
    const response = await connector.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer gly_" + "x".repeat(43),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "export_document", arguments: { project: "p" } },
      }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(authenticate).toHaveBeenCalledTimes(2);
    const { result } = (await response.json()) as {
      result: { content: [{ text: string }, { resource: { blob: string } }] };
    };
    const [metadata, attachment] = result.content;
    const { data: info } = JSON.parse(metadata.text);
    expect(info.status).toBe("exported");
    const bytes = Buffer.from(attachment.resource.blob, "base64");
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes.subarray(-128).toString()).toMatch(/%%EOF\s*$/);
    const hash = createHash("sha256").update(bytes).digest("hex");
    expect(info).toEqual({
      status: "exported",
      mime: "application/pdf",
      hash,
      size: bytes.length,
    });
    expect(attachment).toMatchObject({
      type: "resource",
      resource: { uri: "urn:sha256:" + hash, mimeType: "application/pdf" },
    });
  },
  60_000,
);

it("uses the current room's verified assets, refusing missing inputs before compilation", async () => {
  const { deps, replica, call, generate } = await fixture();
  const bytes = new Uint8Array([0, 1, 2]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  replica.createBinary(
    "/fig.png",
    { type: "binary", hash, mime: "image/png", size: 3 },
    author,
  );
  const missing = await call();
  expect(missing.info).toMatchObject({
    status: "incomplete_inputs",
    missing: [{ path: "/fig.png", reason: "Asset storage is not configured" }],
  });
  expect(generate).not.toHaveBeenCalled();
  deps.readAsset = async (room, file) =>
    room === grant.roomId && file.hash === hash ? bytes : undefined;
  expect((await call()).info.status).toBe("exported");
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({ binaryFiles: [{ path: "/fig.png", bytes }] }),
  );
});

it("denies missing projects, revoked tokens, replaced rooms and stale results", async () => {
  const { deps, replica, call, generate } = await fixture();
  deps.listProjects = async () => [];
  expect((await call()).info.status).toBe("access_unavailable");
  expect(generate).not.toHaveBeenCalled();
  deps.listProjects = async () => [grant];
  let active = true;
  deps.stillAuthorized = async () => active;
  generate.mockImplementationOnce(async () => {
    active = false;
    return pdf;
  });
  expect((await call()).info.status).toBe("access_unavailable");
  active = true;
  const mutable = { ...grant };
  deps.listProjects = async () => [mutable];
  generate.mockImplementationOnce(async () => {
    mutable.connectedAtMs++;
    return pdf;
  });
  expect((await call()).info.status).toBe("access_unavailable");
  deps.listProjects = async () => [grant];
  generate.mockImplementationOnce(async () => {
    deps.listProjects = async () => [{ ...grant, connectedAtMs: 2 }];
    return pdf;
  });
  expect((await call()).info.status).toBe("access_unavailable");
  generate.mockImplementationOnce(async () => {
    replica.create("/a.typ", "x", author);
    return pdf;
  });
  expect((await call()).info.status).toBe("stale_export");
});

it("never delivers malformed, oversized or failed PDF responses or raw service errors", async () => {
  const { deps, call, generate } = await fixture();
  generate.mockResolvedValueOnce(Buffer.from("%PDF-1.7\ntruncated"));
  expect((await call()).info.status).toBe("invalid_pdf");
  generate.mockResolvedValueOnce(new Uint8Array(MAX_EXPORT_PDF_BYTES + 1));
  expect((await call()).info.status).toBe("too_large");
  generate.mockResolvedValueOnce(null);
  expect((await call()).info.status).toBe("compile_failed");
  generate.mockRejectedValueOnce(Error("private-room and source"));
  const failed = (await call()).info;
  expect(failed.status).toBe("export_unavailable");
  expect(JSON.stringify(failed)).not.toMatch(/private-room|source/);
  delete deps.compileService;
  expect((await call()).info.status).toBe("not_configured");
});

it("rejects local export options on hosted deployments before compilation", async () => {
  const { client, generate } = await fixture();
  for (const args of [
    { delivery: "artifact" },
    { delivery: "save" },
    { destPath: "out.pdf" },
    { hash: "a".repeat(64) },
  ]) {
    const result = await client.callTool({
      name: "export_document",
      arguments: { project: "p", ...args },
    });
    expect(result.isError).toBe(true);
  }
  expect(generate).not.toHaveBeenCalled();
  const result = await client.callTool({
    name: "export_document",
    arguments: { project: "p", delivery: "embedded" },
  });
  expect(result.structuredContent).toMatchObject({
    status: "exported",
    mime: "application/pdf",
  });
});
