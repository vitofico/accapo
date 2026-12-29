import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsHostedStorage } from "@galley/persistence";
import { expect, it, vi } from "vitest";
import { CollabProject, sha256Hex } from "@galley/collab";
import type { ConnectorActivityEntry } from "@galley/shared";
import { createConnectorApp } from "./app.js";
import {
  connectorHistory,
  relayHistory,
  type HostedHistory,
} from "./history.js";

const room = "share-owner";
const checkpoint = "1700000000000-" + "a".repeat(64);
const versionId = "connector:" + checkpoint;
const author = { kind: "human", userId: "owner" } as const;

function setup(history: HostedHistory) {
  const grant = {
    projectId: "p",
    roomId: room,
    reviewMode: "ask" as const,
    connectedAtMs: 1,
  };
  let authorized = true;
  const app = createConnectorApp({
    history,
    authenticate: async () =>
      authorized ? { userId: "owner", tokenId: "client" } : null,
    listProjects: async () => [grant],
    withProject: async () => {
      throw Error("history must not open the live replica");
    },
  });
  async function page(name: string, args = {}) {
    const response = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer gly_" + "x".repeat(43),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: { project: "p", ...args } },
      }),
    });
    const data = (await response.json()) as {
      result: { isError?: boolean; content: [{ text: string }] };
    };
    return JSON.parse(data.result.content[0].text);
  }
  async function call(name: string, args = {}) {
    const envelope = await page(name, args);
    if (!envelope.ok) return { error: envelope.error.message };
    if (name === "get_version" && "path" in args) return envelope.data.text;
    return {
      ...envelope.data,
      ...(envelope.meta.truncated !== undefined
        ? { truncated: envelope.meta.truncated }
        : {}),
      ...(envelope.meta.nextCursor !== null
        ? { nextCursor: envelope.meta.nextCursor }
        : {}),
    };
  }
  return {
    call,
    page,
    revoke: () => {
      authorized = false;
    },
    reconnectSameRoom: () => {
      grant.connectedAtMs++;
    },
    reconnect: () => {
      grant.roomId = "share-new";
    },
  };
}

it("lists restorable connector checkpoints, excluding conflicts, audit data, reserved paths and binaries", async () => {
  const conflict = "1700000000001-" + "b".repeat(64);
  const event: ConnectorActivityEntry = {
    version: 1,
    changeId: "edit",
    state: "applied",
    atMs: 10,
    tokenId: "private-id",
    request: "private title",
    files: ["main.typ"],
    ops: 1,
    bytes: 5,
    checkpointId: checkpoint,
  };
  const read = vi.fn(async () =>
    Buffer.from(
      JSON.stringify({
        version: 1,
        files: [
          { path: "main.typ", text: "📚abc" },
          { path: ".galley/project.json", text: "internal" },
        ],
        binaryFiles: [{ path: "/image.png" }],
      }),
    ),
  );
  const connector = connectorHistory(
    { list: async () => [checkpoint, conflict], read },
    {
      read: async () => [
        event,
        {
          ...event,
          changeId: "conflict",
          state: "conflict",
          checkpointId: conflict,
        },
      ],
    },
  );
  const { call } = setup({
    connector,
    relay: {
      list: async () => {
        throw Error("private relay detail");
      },
      read: async () => [],
    },
  });
  const result = await call("list_versions");
  expect(result).toMatchObject({
    incomplete: true,
    unavailable: ["relay"],
    versions: [
      { id: versionId, source: "connector", createdAt: 1700000000000 },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/private|share-owner/);
  expect(read).not.toHaveBeenCalled();
  expect(await call("get_version", { versionId })).toEqual({
    files: [{ path: "/main.typ", size: 5 }],
    truncated: false,
  });
  expect(await call("get_version", { versionId, path: "main.typ" })).toBe(
    "📚abc",
  );
  expect(read).toHaveBeenCalledWith(room, checkpoint);
  expect(
    await call("get_version", {
      versionId,
      path: ".galley/project.json",
    }),
  ).toHaveProperty("error");
  expect(
    await call("get_version", {
      versionId: "connector:" + conflict,
      path: "main.typ",
    }),
  ).toHaveProperty("error");
  expect(read).toHaveBeenCalledTimes(2);
});

it("reads authenticated relay checkpoints only through the configured history API and verifies the digest", async () => {
  const replica = new CollabProject();
  replica.create("/main.typ", "retained", author);
  replica.delete(replica.create("/old.typ", "removed", author), author);
  const bytes = replica.encodeState();
  replica.destroy();
  const id = "1700000000000-" + (await sha256Hex(bytes));
  const urls: string[] = [];
  let corrupt = false;
  const relay = relayHistory(
    "wss://relay.invalid/sync",
    async (input, init) => {
      urls.push(String(input));
      expect(init?.headers).toBeUndefined();
      expect(init?.redirect).toBe("error");
      expect(init?.method ?? "GET").toBe("GET");
      return String(input).endsWith(room)
        ? Response.json([{ id, size: bytes.length }])
        : new Response(corrupt ? "invalid" : new Uint8Array(bytes));
    },
  );
  const { call } = setup({ relay });
  const versionId = "relay:" + id;
  expect(await call("list_versions")).toMatchObject({
    versions: [{ id: versionId, source: "relay" }],
  });
  expect(await call("get_version", { versionId })).toEqual({
    files: [{ path: "/main.typ", size: 8 }],
    truncated: false,
  });
  expect(urls).toEqual([
    "https://relay.invalid/sync/history/" + room,
    "https://relay.invalid/sync/history/" + room + "/" + id,
  ]);
  corrupt = true;
  expect(
    await call("get_version", { versionId, path: "main.typ" }),
  ).toHaveProperty("error");
});

it.each(["revoke", "reconnect", "reconnectSameRoom"] as const)(
  "revalidates access before delivery after %s",
  async (action) => {
    const read = vi.fn(async () => {
      access[action]();
      return [{ path: "main.typ", text: "private" }];
    });
    const access = setup({
      connector: { list: async () => [checkpoint], read },
    });
    const args = { versionId, path: "main.typ" };
    expect(
      await access.call("get_version", { ...args, project: "other" }),
    ).toHaveProperty("error");
    expect(read).not.toHaveBeenCalled();
    const result = await access.call("get_version", args);
    expect(result).toHaveProperty("error");
    expect(JSON.stringify(result)).not.toContain("private");
  },
);

it("pages retained snapshots, refuses unknown IDs, unsafe and ambiguous text", async () => {
  const ids = Array.from(
    { length: 201 },
    (_, i) => String(1700000000000 + i) + "-" + "a".repeat(64),
  );
  const read = vi.fn(async () => [{ path: "main.typ", text: "x" }]);
  const { call } = setup({ connector: { list: async () => ids, read } });
  const first = await call("list_versions");
  expect(first.versions).toHaveLength(200);
  expect(first.versions[0].id).toBe("connector:" + ids[200]);
  expect(first.nextCursor).toBe("200");
  expect(
    (await call("list_versions", { cursor: first.nextCursor })).versions,
  ).toMatchObject([{ id: "connector:" + ids[0] }]);
  for (const args of [
    { versionId: "../x", path: "main.typ" },
    { versionId, path: "../x" },
    { versionId: "browser-id", path: "main.typ" },
  ])
    expect(await call("get_version", args)).toHaveProperty("error");
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce([
    { path: "/x", text: "one" },
    { path: "x", text: "two" },
  ]);
  expect(await call("get_version", { versionId })).toHaveProperty("error");
});

it("reads a long checkpoint file in pages without splitting a character", async () => {
  const text = "x".repeat(23_999) + "📚" + "y".repeat(35_999);
  const { call, page } = setup({
    connector: {
      list: async () => [checkpoint],
      read: async () => [{ path: "main.typ", text }],
    },
  });
  const args = { versionId, path: "main.typ" };
  const pages: string[] = [];
  let cursor: string | null = null;
  do {
    const answer = await page("get_version", {
      ...args,
      ...(cursor && { cursor }),
    });
    pages.push(answer.data.text);
    cursor = answer.meta.nextCursor;
  } while (cursor);
  expect(pages.map((p) => p.length)).toEqual([23_999, 24_000, 12_001]);
  expect(pages.join("")).toBe(text);
  for (const bad of ["24000", "60000"])
    expect(await call("get_version", { ...args, cursor: bad })).toHaveProperty(
      "error",
    );
});

it("pages version files after excluding reserved metadata in stable path order", async () => {
  const files = Array.from({ length: 201 }, (_, index) => ({
    path: `notes/${String(index).padStart(3, "0")}.typ`,
    text: "📚",
  })).reverse();
  files.unshift({ path: ".galley/project.json", text: "internal" });
  const { call } = setup({
    connector: { list: async () => [checkpoint], read: async () => files },
  });
  const first = await call("get_version", { versionId });
  expect(first).toMatchObject({ truncated: true, nextCursor: "200" });
  expect(first.files).toHaveLength(200);
  expect(first.files[199]).toEqual({ path: "/notes/199.typ", size: 2 });
  const last = await call("get_version", {
    versionId,
    cursor: first.nextCursor,
  });
  expect(last).toEqual({
    files: [{ path: "/notes/200.typ", size: 2 }],
    truncated: false,
  });
});

it("reads the sync server's retained FsHostedStorage copy through the hosted MCP endpoint", async () => {
  // Runtime import keeps sync sources outside the MCP TypeScript rootDir.
  const spec = "../../../sync/src/sync-server.js";
  const { startSyncServer } = (await import(spec)) as {
    startSyncServer(
      port: number,
      options: {
        hostedStorage: FsHostedStorage;
        capabilityRooms: {
          isCapabilityRoom(room: string): boolean;
          authorize(room: string): Promise<boolean>;
        };
      },
    ): Promise<{ port: number; close(): Promise<void> }>;
  };
  const root = await mkdtemp(join(tmpdir(), "accapo-relay-history-"));
  const project = new CollabProject();
  try {
    const storage = new FsHostedStorage(root, {
      reserve: async () => () => {},
      release: () => {},
    });
    const main = project.create("/main.typ", "saved draft", author);
    const saved = await storage.checkpoint(room, project.encodeState());
    expect(saved).toBeDefined();
    project.transactFile(
      main,
      (body) => body.insert(0, "later change "),
      author,
    );
    let allowed = true;
    const authorize = vi.fn(async (id: string) => allowed && id === room);
    const relay = await startSyncServer(0, {
      hostedStorage: storage,
      capabilityRooms: {
        isCapabilityRoom: (id) => id.startsWith("share-"),
        authorize,
      },
    });
    try {
      const { call } = setup({
        relay: relayHistory("ws://127.0.0.1:" + relay.port),
      });
      const versionId = "relay:" + saved!.id;
      expect(await call("list_versions")).toMatchObject({
        versions: [
          { id: versionId, source: "relay", createdAt: saved!.createdAt },
        ],
        incomplete: false,
      });
      expect(await call("get_version", { versionId })).toEqual({
        files: [{ path: "/main.typ", size: 11 }],
        truncated: false,
      });
      expect(await call("get_version", { versionId, path: "/main.typ" })).toBe(
        "saved draft",
      );
      allowed = false;
      expect(
        await call("get_version", { versionId, path: "/main.typ" }),
      ).toHaveProperty("error");
      expect(authorize.mock.calls).toEqual([[room], [room], [room], [room]]);
    } finally {
      await relay.close();
    }
  } finally {
    project.destroy();
    await rm(root, { recursive: true, force: true });
  }
});
