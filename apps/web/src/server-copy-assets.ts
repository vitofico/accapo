import {
  BlobTransport,
  type BinaryFileSnapshot,
  type CollabProject,
  type WebSocketLike,
} from "@galley/collab";
import {
  hostedStorageEnabled,
  HOSTED_BLOB_SUBPROTOCOL,
} from "./blob-session.js";
import {
  blobDbName,
  IndexeddbBlobBackend,
  PersistentBlobStore,
} from "./idb-blob-store.js";

const ASSET_TRANSFER_TIMEOUT_MS = 30_000;
const SHARE_ASSET_TIMEOUT_MS = 8_000;

/** Transfer verified bytes through the hosted, quota-enforced channel. */
async function transferHostedAsset(
  url: string,
  file: BinaryFileSnapshot,
  store: PersistentBlobStore,
  signal: AbortSignal,
  uploadBytes?: Uint8Array,
  timeoutMs = ASSET_TRANSFER_TIMEOUT_MS,
  onStored?: () => void,
) {
  signal.throwIfAborted();
  let received!: (bytes: Uint8Array) => void;
  const stored = new Promise<Uint8Array>((resolve) => {
    received = resolve;
  });
  const transport = new BlobTransport(
    () =>
      new WebSocket(url, HOSTED_BLOB_SUBPROTOCOL) as unknown as WebSocketLike,
    {
      reconnect: false,
      requestRetryMs: 500,
      onBlob: async (blob) => {
        signal.throwIfAborted();
        await store.put(blob.bytes, { mime: file.mime });
        if (!(await store.get(file.hash))) throw new Error("The recovered file could not be verified.");
        if (!signal.aborted) onStored?.();
        received(blob.bytes);
      },
    },
  );
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("Server copy asset transfer interrupted"));
  });
  const timer = setTimeout(cancel, timeoutMs);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    transport.connect();
    if (uploadBytes === undefined && !transport.request(file.hash, file.size))
      throw new Error("Invalid server copy asset");
    return await Promise.race([
      cancelled,
      uploadBytes === undefined
        ? stored
        : transport.send(uploadBytes, file.hash, file.mime).done,
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    transport.disconnect();
  }
}

/** Back up locally granted bytes or bytes fetched independently from hosted storage. */
async function syncAsset(
  relay: string,
  roomId: string,
  file: BinaryFileSnapshot,
  store: PersistentBlobStore,
  restore: boolean,
  signal: AbortSignal,
  getShareRoom?: () => string | undefined,
  onStored?: () => void,
) {
  const roomUrl = (id: string) => `${relay}/${encodeURIComponent(id)}`;
  const target = roomUrl(roomId);
  const bytes = await store.get(file.hash);
  signal.throwIfAborted();
  if (restore) {
    if (bytes?.length !== file.size)
      await transferHostedAsset(target, file, store, signal);
    return;
  }
  if (bytes?.length === file.size && (await store.isServable(file.hash))) {
    await transferHostedAsset(target, file, store, signal, bytes);
    return;
  }

  const shareRoom = getShareRoom?.();
  if (shareRoom !== undefined && shareRoom !== roomId) {
    const published = await transferHostedAsset(
      roomUrl(shareRoom),
      file,
      store,
      signal,
      undefined,
      SHARE_ASSET_TIMEOUT_MS,
      onStored,
    ).catch(() => undefined);
    // These bytes came from the relay's storage for this share. Keep the browser
    // cache neutral and use this proof only for this upload into the owner's copy.
    if (published && getShareRoom?.() === shareRoom) {
      await transferHostedAsset(target, file, store, signal, published);
      return;
    }
  }
  await transferHostedAsset(target, file, store, signal, undefined, ASSET_TRANSFER_TIMEOUT_MS, onStored);
}

const assetKey = (file: BinaryFileSnapshot): string =>
  `${file.hash}:${file.size}`;

/** A deleted pointer still owns its bytes so the project can restore the file. */
function pendingCopyAssets(
  project: CollabProject,
  completed: ReadonlySet<string>,
) {
  return project
    .allBinaryFiles()
    .filter((file) => !completed.has(assetKey(file)));
}

export async function syncCopyAssets(
  project: CollabProject,
  projectId: string,
  syncUrl: string,
  roomId: string,
  restore = false,
  signal = new AbortController().signal,
  completed = new Set<string>(),
  getShareRoom?: () => string | undefined,
  onStored?: () => void,
  onCompleted?: () => void,
) {
  const hosted = hostedStorageEnabled();
  if (!hosted && !restore) return;
  signal.throwIfAborted();
  const files = pendingCopyAssets(project, completed);
  if (!files.length) return;
  const backend = new IndexeddbBlobBackend(blobDbName(projectId));
  const store = new PersistentBlobStore(backend);
  const relay = syncUrl.replace(/\/+$/, "");
  let incomplete = false;
  try {
    for (const file of files) {
      const key = assetKey(file);
      if (completed.has(key)) continue;
      signal.throwIfAborted();
      try {
        if (!hosted) {
          if ((await store.get(file.hash))?.length !== file.size) incomplete = true;
          continue;
        }
        await syncAsset(
          relay,
          roomId,
          file,
          store,
          restore,
          signal,
          getShareRoom,
          onStored,
        );
        signal.throwIfAborted();
        completed.add(key);
        onCompleted?.();
      } catch {
        signal.throwIfAborted();
        incomplete = true;
      }
    }
  } finally {
    await backend.close();
  }
  if (incomplete) throw new Error("Some referenced assets could not be copied");
}

/** A single sequential pass owns the transport; edits during it schedule the next pass. */
export function watchCopyAssets(
  project: CollabProject,
  projectId: string,
  syncUrl: string,
  roomId: string,
  status: (state: "server" | "assets") => void,
  getShareRoom?: () => string | undefined,
  onStored?: () => void,
) {
  const controller = new AbortController();
  const completed = new Set<string>();
  let running = false;
  let pending = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let arrival: ReturnType<typeof setTimeout> | undefined;
  const notify = () => {
    if (arrival || !onStored || controller.signal.aborted) return;
    arrival = setTimeout(() => {
      arrival = undefined;
      if (!controller.signal.aborted) onStored();
    }, 60);
  };
  const update = async () => {
    pending = true;
    if (running) return;
    clearTimeout(retry);
    running = true;
    try {
      while (pending && !controller.signal.aborted) {
        pending = false;
        if (
          hostedStorageEnabled() &&
          pendingCopyAssets(project, completed).length
        )
          status("assets");
        await syncCopyAssets(
          project,
          projectId,
          syncUrl,
          roomId,
          false,
          controller.signal,
          completed,
          getShareRoom,
          notify,
        );
      }
      if (!controller.signal.aborted) status("server");
    } catch {
      if (!controller.signal.aborted) {
        status("assets");
        retry = setTimeout(() => void update(), 30_000);
      }
    } finally {
      running = false;
    }
  };
  const unsubscribe = project.onBinaryFilesChanged(update);
  void update();
  return () => {
    clearTimeout(retry);
    clearTimeout(arrival);
    unsubscribe();
    controller.abort();
  };
}
