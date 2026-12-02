import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { registerCapabilityRoom, revokeProjectHumanShares } from "@galley/auth";
import {
  CollabConnection,
  CollabDocument,
  WebSocketTransport,
  type WebSocketLike,
} from "@galley/collab";
import { FsCapabilityRoomRegistry } from "@galley/persistence";
import { BLOB_SUBPROTOCOL } from "./blob-handler.js";
import { buildSyncOptions } from "./server-config.js";
import { startSyncServer, type SyncServerHandle } from "./sync-server.js";

const owner = "alice";
const projectId = "shared-draft";
const firstCandidate = `share-${"a".repeat(32)}`;
const secondCandidate = `share-${"b".repeat(32)}`;
const settle = { timeout: 4_000, interval: 20 };

let dataDir: string;
let relay: SyncServerHandle | undefined;
const sockets = new Set<WebSocket>();

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "galley-managed-share-race-"));
  relay = await startSyncServer(
    0,
    buildSyncOptions({
      GALLEY_SYNC_AUTH: "required",
      GALLEY_SESSION_DIR: join(dataDir, "sessions"),
      GALLEY_DATA_DIR: dataDir,
      GALLEY_SYNC_ALLOWED_ORIGINS: "https://app.test",
    }),
  );
});

afterEach(async () => {
  for (const socket of sockets) socket.terminate();
  sockets.clear();
  await relay?.close();
  await rm(dataDir, { recursive: true, force: true });
});

function register(store: FsCapabilityRoomRegistry, roomId: string) {
  const nowMs = Date.now();
  return registerCapabilityRoom(store, {
    body: { roomId, kind: "share", projectId, humanShare: true },
    userId: owner,
    sessionExpiresAtMs: nowMs + 60_000,
    nowMs,
    allowHumanShare: true,
  });
}

function deleteShare(store: FsCapabilityRoomRegistry) {
  return revokeProjectHumanShares(store, {
    userId: owner,
    projectId,
    deleteProject: true,
    nowMs: Date.now(),
  });
}

function registrationGate() {
  let notify!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    notify = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    pause: () => {
      notify();
      return ready;
    },
    reached: (registration: ReturnType<typeof register>) =>
      Promise.race([
        reached,
        registration.then((result) => {
          throw new Error(
            `Registration returned ${result.status} before attempting to publish`,
          );
        }),
      ]),
    release,
  };
}

function pauseStaging(store: FsCapabilityRoomRegistry) {
  const gate = registrationGate();
  const bind = store.bindProjectShareRoom.bind(store);
  store.bindProjectShareRoom = async (...args) => {
    await gate.pause();
    return bind(...args);
  };
  return gate;
}

/** Block after an active state has been chosen but before it can be published. */
function pauseCreate(store: FsCapabilityRoomRegistry) {
  const gate = registrationGate();
  const append = store.appendProjectShare.bind(store);
  store.appendProjectShare = async (...args) => {
    if (args[2].kind === "active") await gate.pause();
    return append(...args);
  };
  return gate;
}

function connect(roomId: string, protocol?: string) {
  const socket = new WebSocket(
    `ws://127.0.0.1:${relay!.port}/${roomId}`,
    protocol,
  );
  sockets.add(socket);
  socket.on("error", () => {
    // A closed connection is asserted below where appropriate.
  });
  socket.once("close", () => sockets.delete(socket));
  return socket;
}

async function expectDenied(roomId: string) {
  const socket = connect(roomId);
  let messages = 0;
  socket.on("message", () => {
    messages++;
  });
  const code = await new Promise<number>((resolve) =>
    socket.once("close", resolve),
  );
  expect({ code, messages }).toEqual({ code: 1008, messages: 0 });
}

function replica(roomId: string, source = "") {
  const doc = new CollabDocument(source);
  let closeCode: number | undefined;
  const connection = new CollabConnection(
    doc,
    new WebSocketTransport(
      () => {
        const socket = connect(roomId);
        socket.once("close", (code) => {
          closeCode = code;
        });
        return socket as unknown as WebSocketLike;
      },
      { reconnect: { enabled: false } },
    ),
  );
  connection.connect();
  return {
    source: () => doc.getSource(),
    closeCode: () => closeCode,
    destroy: () => {
      connection.destroy();
      doc.destroy();
    },
  };
}

it("returns one editor and viewer pair when two web replicas publish distinct candidates", async () => {
  // The API mutex is keyed by store identity. Independent registry instances
  // share only the directory. Let both complete their legacy lookups before
  // staging either record, then force both distinct candidates to reach CAS.
  const webA = new FsCapabilityRoomRegistry(dataDir);
  const webB = new FsCapabilityRoomRegistry(dataDir);
  const stageA = pauseStaging(webA);
  const stageB = pauseStaging(webB);
  const gateA = pauseCreate(webA);
  const gateB = pauseCreate(webB);
  const createA = register(webA, firstCandidate);
  const createB = register(webB, secondCandidate);
  try {
    await Promise.all([stageA.reached(createA), stageB.reached(createB)]);
    stageA.release();
    stageB.release();
    await Promise.all([gateA.reached(createA), gateB.reached(createB)]);
  } finally {
    stageA.release();
    stageB.release();
    gateA.release();
    gateB.release();
  }
  const [a, b] = await Promise.all([createA, createB]);
  expect(a.status).toBe(200);
  expect(b).toEqual(a);
  expect(
    await register(new FsCapabilityRoomRegistry(dataDir), secondCandidate),
  ).toEqual(a);
  if (a.status !== 200 || !a.body.ok || !a.body.roomId || !a.body.viewerRoomId)
    throw new Error("Managed invitation is missing");
  const { roomId, viewerRoomId } = a.body;
  const editor = replica(roomId, "One shared document");
  const viewer = replica(viewerRoomId);
  try {
    await vi.waitFor(() => {
      expect(viewer.source()).toBe("One shared document");
      expect(relay!.roomCount()).toBe(1);
    }, settle);
    await expectDenied(
      roomId === firstCandidate ? secondCandidate : firstCandidate,
    );
  } finally {
    viewer.destroy();
    editor.destroy();
  }
});

it("denies an unpublished candidate when deletion commits first", async () => {
  const creator = new FsCapabilityRoomRegistry(dataDir);
  const deleter = new FsCapabilityRoomRegistry(dataDir);
  const gate = pauseCreate(creator);
  const create = register(creator, firstCandidate);
  try {
    await gate.reached(create);
    await expectDenied(firstCandidate);
    expect((await deleteShare(deleter)).status).toBe(200);
  } finally {
    gate.release();
  }
  expect((await create).status).toBe(410);
  expect((await register(deleter, secondCandidate)).status).toBe(410);
  await expectDenied(firstCandidate);
});

it("closes active invitations and prevents a new replica from sharing after deletion", async () => {
  const writer = new FsCapabilityRoomRegistry(dataDir);
  const result = await register(writer, firstCandidate);
  if (
    result.status !== 200 ||
    !result.body.ok ||
    !result.body.roomId ||
    !result.body.viewerRoomId
  )
    throw new Error("Managed invitation is missing");
  const { roomId, viewerRoomId } = result.body;
  const editor = replica(roomId, "Available before deletion");
  const viewer = replica(viewerRoomId);
  const assetSocket = connect(viewerRoomId, BLOB_SUBPROTOCOL);
  const assetClosed = new Promise<number>((resolve) =>
    assetSocket.once("close", resolve),
  );
  try {
    await vi.waitFor(() => {
      expect(viewer.source()).toBe("Available before deletion");
      expect(relay!.blobConnCount(roomId)).toBe(1);
    }, settle);
    expect(
      (await deleteShare(new FsCapabilityRoomRegistry(dataDir))).status,
    ).toBe(200);
    await vi.waitFor(() => {
      expect(editor.closeCode()).toBe(1008);
      expect(viewer.closeCode()).toBe(1008);
    }, settle);
    expect(await assetClosed).toBe(1008);
    await Promise.all([expectDenied(roomId), expectDenied(viewerRoomId)]);
    expect(
      (await register(new FsCapabilityRoomRegistry(dataDir), secondCandidate))
        .status,
    ).toBe(410);
  } finally {
    viewer.destroy();
    editor.destroy();
  }
});

it("allows a new pair after an ordinary stop without reviving old invitations", async () => {
  const webA = new FsCapabilityRoomRegistry(dataDir);
  const webB = new FsCapabilityRoomRegistry(dataDir);
  const first = await register(webA, firstCandidate);
  if (first.status !== 200 || !first.body.roomId || !first.body.viewerRoomId)
    throw new Error("Managed invitation is missing");
  expect(
    (
      await revokeProjectHumanShares(webB, {
        userId: owner,
        projectId,
        deleteProject: false,
        nowMs: Date.now(),
      })
    ).status,
  ).toBe(200);
  const next = await register(webB, secondCandidate);
  expect(next.status).toBe(200);
  expect(next.body).not.toEqual(first.body);
  await Promise.all([
    expectDenied(first.body.roomId),
    expectDenied(first.body.viewerRoomId),
  ]);
});

it("finds and revokes a legacy editor whose project is recorded only on its viewer alias", async () => {
  const webA = new FsCapabilityRoomRegistry(dataDir);
  const nowMs = Date.now();
  const legacyViewer = `view-${"a".repeat(32)}`;
  await webA.put({
    version: 1,
    roomId: firstCandidate,
    kind: "share",
    createdBy: owner,
    createdAtMs: nowMs,
  });
  await webA.put({
    version: 1,
    roomId: legacyViewer,
    kind: "share-viewer",
    createdBy: owner,
    createdAtMs: nowMs,
    projectId,
    viewerForRoomId: firstCandidate,
  });
  expect(await register(webA, secondCandidate)).toEqual({
    status: 200,
    body: { ok: true, roomId: firstCandidate, viewerRoomId: legacyViewer },
  });
  const editor = replica(firstCandidate, "Kept in an earlier Galley version");
  const viewer = replica(legacyViewer);
  try {
    await vi.waitFor(
      () => expect(viewer.source()).toBe("Kept in an earlier Galley version"),
      settle,
    );
    expect(
      (await deleteShare(new FsCapabilityRoomRegistry(dataDir))).status,
    ).toBe(200);
    await Promise.all([
      expectDenied(firstCandidate),
      expectDenied(legacyViewer),
    ]);
  } finally {
    viewer.destroy();
    editor.destroy();
  }
});
