import { createHash } from "node:crypto";
import { CollabProject } from "@galley/collab";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncCopyAssets, watchCopyAssets } from "./server-copy-assets.js";

const state = vi.hoisted(() => ({
  browser: new Map<string, Map<string, Uint8Array>>(),
  hosted: new Map<string, Uint8Array>(),
  granted: new Set<string>(),
  upload: vi.fn(),
  download: vi.fn(),
}));

vi.mock("./idb-blob-store.js", () => {
  class IndexeddbBlobBackend {
    readonly bytes: Map<string, Uint8Array>;

    constructor(projectId: string) {
      this.bytes = state.browser.get(projectId) ?? new Map();
      state.browser.set(projectId, this.bytes);
    }

    async close() {}
  }
  class PersistentBlobStore {
    constructor(private readonly backend: IndexeddbBlobBackend) {}

    async get(hash: string) {
      return this.backend.bytes.get(hash);
    }

    async put(bytes: Uint8Array) {
      this.backend.bytes.set(
        createHash("sha256").update(bytes).digest("hex"),
        bytes,
      );
    }

    async isServable(hash: string) {
      return state.granted.has(hash);
    }
  }
  return {
    blobDbName: (id: string) => id,
    IndexeddbBlobBackend,
    PersistentBlobStore,
  };
});

vi.mock("@galley/collab", async (load) => ({
  ...(await load<typeof import("@galley/collab")>()),
  BlobTransport: class {
    private connected = false;
    private readonly room: string;

    constructor(
      socket: () => { url: string },
      private readonly options: {
        onBlob: (blob: { bytes: Uint8Array }) => Promise<void>;
      },
    ) {
      this.room = new URL(socket().url).pathname.slice(1);
    }

    connect() {
      this.connected = true;
    }

    disconnect() {
      this.connected = false;
    }

    send(bytes: Uint8Array, hash: string) {
      state.upload(this.room, hash);
      state.hosted.set(`${this.room}:${hash}`, bytes);
      return { done: Promise.resolve() };
    }

    request(hash: string, size: number) {
      state.download(this.room, hash);
      const bytes = state.hosted.get(`${this.room}:${hash}`);
      queueMicrotask(() => {
        if (this.connected && bytes?.length === size)
          void this.options.onBlob({ bytes }).catch(() => undefined);
      });
      return true;
    }
  },
}));

const human = { kind: "human", userId: "writer" } as const;
const relay = "wss://relay.example";
const room = "copy";
const share = "shared";
function image(value: number) {
  const bytes = Uint8Array.of(value);
  return { hash: createHash("sha256").update(bytes).digest("hex"), bytes };
}
const first = image(0);
const second = image(1);

function addImage(project: CollabProject, path: string, asset: typeof first) {
  return project.createBinary(
    path,
    {
      type: "binary",
      hash: asset.hash,
      size: asset.bytes.length,
      mime: "image/png",
    },
    human,
  );
}

let project: CollabProject;
beforeEach(() => {
  vi.stubGlobal("__GALLEY_CONFIG__", { hostedStorage: true });
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor(readonly url: string) {}
    },
  );
  state.browser.clear();
  state.hosted.clear();
  state.granted.clear();
  vi.clearAllMocks();
  project = new CollabProject();
});

afterEach(() => {
  project.destroy();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("backs up and restores the bytes of a file already deleted at first backup", async () => {
  const file = addImage(project, "/figure.png", first);
  project.deleteBinary(file, human);
  project.deleteBinary(addImage(project, "/figure-copy.png", first), human);
  state.browser.set("original", new Map([[first.hash, first.bytes]]));
  state.granted.add(first.hash);

  await syncCopyAssets(project, "original", relay, room);
  expect(state.upload.mock.calls).toEqual([[room, first.hash]]);
  expect(state.hosted.get(`${room}:${first.hash}`)).toEqual(first.bytes);

  await syncCopyAssets(project, "fresh", relay, room, true);
  expect(state.download.mock.calls).toEqual([[room, first.hash]]);
  expect(state.browser.get("fresh")?.get(first.hash)).toEqual(first.bytes);
  project.restoreBinary(file, human);
  expect(project.getBinary(file)).toMatchObject({
    hash: first.hash,
    deleted: false,
  });
});

it("coalesces verified late assets and suppresses notifications after retirement", async () => {
  vi.useFakeTimers();
  addImage(project,"/a.png",first);
  addImage(project,"/b.png",second);
  state.hosted.set(`${room}:${first.hash}`, first.bytes);
  state.hosted.set(`${room}:${second.hash}`, second.bytes);
  const notify = vi.fn();
  const stop = watchCopyAssets(project,"fresh",relay,room,vi.fn(),undefined,notify);
  await vi.advanceTimersByTimeAsync(1);
  expect(state.browser.get("fresh")?.size).toBe(2);
  expect(notify).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(notify).toHaveBeenCalledOnce();
  stop();
  const retire = watchCopyAssets(project,"second",relay,room,vi.fn(),undefined,notify);
  await vi.advanceTimersByTimeAsync(1);
  retire();
  await vi.advanceTimersByTimeAsync(100);
  expect(notify).toHaveBeenCalledOnce();
});

it("reports a missing hosted asset until it can be retrieved without uploading ungranted bytes", async () => {
  vi.useFakeTimers();
  project.deleteBinary(addImage(project, "/figure.png", first), human);
  addImage(project, "/other.png", second);
  state.browser.set(
    "original",
    new Map([
      [first.hash, first.bytes],
      [second.hash, second.bytes],
    ]),
  );
  state.granted.add(second.hash);
  const report = vi.fn();
  const stop = watchCopyAssets(project, "original", relay, room, report);
  try {
    expect(report).toHaveBeenLastCalledWith("assets");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(report).toHaveBeenLastCalledWith("assets");
    expect(state.upload.mock.calls).toEqual([[room, second.hash]]);

    state.hosted.set(`${room}:${first.hash}`, first.bytes);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(report).toHaveBeenLastCalledWith("server");
    expect(state.upload.mock.calls).toEqual([[room, second.hash]]);
    expect(state.download.mock.calls).toEqual([
      [room, first.hash],
      [room, first.hash],
    ]);
  } finally {
    stop();
  }
});

it("keeps recovered bytes while a partial restore retries the missing asset", async () => {
  vi.useFakeTimers();
  addImage(project, "/figure.png", first);
  project.deleteBinary(addImage(project, "/other.png", second), human);
  state.hosted.set(`${room}:${first.hash}`, first.bytes);

  const incomplete = expect(
    syncCopyAssets(project, "fresh", relay, room, true),
  ).rejects.toThrow("Some referenced assets could not be copied");
  await vi.advanceTimersByTimeAsync(30_000);
  await incomplete;
  expect(state.browser.get("fresh")?.get(first.hash)).toEqual(first.bytes);

  state.hosted.set(`${room}:${second.hash}`, second.bytes);
  await syncCopyAssets(project, "fresh", relay, room, true);
  expect(state.browser.get("fresh")?.get(second.hash)).toEqual(second.bytes);
  expect(state.download.mock.calls).toEqual([
    [room, first.hash],
    [room, second.hash],
    [room, second.hash],
  ]);
});

it("uses the verified hosted share bytes for an owner copy even when the browser cache is neutral", async () => {
  vi.useFakeTimers();
  addImage(project, "/figure.png", first);
  state.browser.set("original", new Map([[first.hash, first.bytes]]));
  state.hosted.set(`${share}:${first.hash}`, first.bytes);
  const report = vi.fn();
  const stop = watchCopyAssets(
    project,
    "original",
    relay,
    room,
    report,
    () => share,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenLastCalledWith("server");
    expect(state.download.mock.calls).toEqual([[share, first.hash]]);
    expect(state.upload.mock.calls).toEqual([[room, first.hash]]);
    expect(state.hosted.get(`${room}:${first.hash}`)).toEqual(first.bytes);
    expect(state.granted.has(first.hash)).toBe(false);
  } finally {
    stop();
  }
});

it.each([false, true])(
  "leaves the copy incomplete when the recorded share proof is unavailable (share changed: %s)",
  async (changed) => {
    vi.useFakeTimers();
    addImage(project, "/locally-staged.png", first);
    state.browser.set("original", new Map([[first.hash, first.bytes]]));
    if (changed) state.hosted.set(`${share}:${first.hash}`, first.bytes);
    const getShareRoom = changed
      ? vi.fn().mockReturnValueOnce(share).mockReturnValue(undefined)
      : () => share;
    const report = vi.fn();
    const stop = watchCopyAssets(
      project,
      "original",
      relay,
      room,
      report,
      getShareRoom,
    );
    try {
      await vi.advanceTimersByTimeAsync(38_000);
      expect(report).toHaveBeenLastCalledWith("assets");
      expect(state.download.mock.calls).toEqual([
        [share, first.hash],
        [room, first.hash],
      ]);
      expect(state.upload).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);
