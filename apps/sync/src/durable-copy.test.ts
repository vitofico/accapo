import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import {
  CollabConnection,
  decodeDurableDelivery,
  DURABLE_DELIVERY_MESSAGE,
  encodeDurableDelivery,
  WebSocketTransport,
  type DurableDeliveryFrame,
  type WebSocketLike,
} from "@galley/collab";
import { FsCrdtStore } from "@galley/persistence";
import { startSyncServer } from "./sync-server.js";

it("confirms a copy only after a delete-only edit reaches durable storage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "galley-copy-delete-"));
  const store = new FsCrdtStore(dir);
  const flush = vi.spyOn(store, "flush");
  const room = "test-copy";
  const doc = new Y.Doc();
  const text = doc.getText("main");
  text.insert(0, "draft");
  await store.appendUpdate(room, Y.encodeStateAsUpdate(doc));
  const beforeDelete = Y.encodeStateVector(doc);
  text.delete(0, 5);
  expect(Y.encodeStateVector(doc)).toEqual(beforeDelete);

  const relay = await startSyncServer(0, {
    crdtStore: store,
    durableReplica: (name) => room === name,
  });
  const url = `ws://127.0.0.1:${relay.port}/${room}`;
  const peer = new WebSocket(url);
  const connection = new CollabConnection(
    { doc },
    new WebSocketTransport(
      () => new WebSocket(url) as unknown as WebSocketLike,
    ),
  );
  try {
    const replies: DurableDeliveryFrame[] = [];
    peer.on("message", (data) => {
      const bytes = new Uint8Array(data as Buffer);
      if (bytes[0] === DURABLE_DELIVERY_MESSAGE)
        replies.push(decodeDurableDelivery(bytes));
    });
    await new Promise<void>((resolve, reject) => {
      peer.once("open", resolve);
      peer.once("error", reject);
    });
    peer.send(
      encodeDurableDelivery({
        kind: "snapshot",
        token: "copy-before-delete-delivery",
        snapshot: Y.encodeSnapshot(Y.snapshot(doc)),
      }),
    );
    await vi.waitFor(() =>
      expect(replies).toEqual([
        { kind: "unavailable", token: "copy-before-delete-delivery" },
      ]),
    );

    connection.connect();
    await new Promise<void>((resolve) => connection.onSynced(resolve));
    expect(await connection.confirmPersisted(4_000)).toBe(true);
    expect(flush).toHaveBeenCalledWith(room, false);
    const restored = new Y.Doc();
    try {
      for (const update of await store.loadUpdates(room))
        Y.applyUpdate(restored, update);
      expect(restored.getText("main").toString()).toBe("");
    } finally {
      restored.destroy();
    }
    text.insert(0, "replacement");
    expect(await connection.confirmPersisted(4_000)).toBe(true);
    expect(flush).toHaveBeenLastCalledWith(room, true);
  } finally {
    connection.destroy();
    doc.destroy();
    peer.terminate();
    await relay.close();
    await rm(dir, { recursive: true, force: true });
  }
});
