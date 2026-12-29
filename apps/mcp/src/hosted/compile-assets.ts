import { createHash } from "node:crypto";
import { WebSocket as WS } from "ws";
import {
  BlobTransport,
  type BinaryFileSnapshot,
  type CollabProject,
  type WebSocketLike,
} from "@galley/collab";
import type { ProjectInput } from "@galley/shared";

export const MAX_HOSTED_COMPILE_ASSET_BYTES = 4 * 1024 * 1024;
const ASSETS_TIMEOUT_MS = 10_000;
/** The relay stays silent about an asset it lacks, so each one gets its own, shorter limit. */
const ASSET_TIMEOUT_MS = 4_000;
/** What the relay's outgoing buffer serves at once. It ignores further requests until they are retried. */
const CONCURRENT_ASSETS = 2;
export type HostedAssetReader = (
  roomId: string,
  file: BinaryFileSnapshot,
  signal: AbortSignal,
) => Promise<Uint8Array | undefined>;
export type HostedCompileInput =
  | { ok: true; input: ProjectInput }
  | {
      ok: false;
      status: "incomplete_inputs";
      missing: { path: string; reason: string }[];
    };

/** Resolve only this authorized project's pointers; never read relay files or retain assets. */
export async function resolveHostedCompileInput(
  project: CollabProject,
  roomId: string,
  readAsset?: HostedAssetReader,
): Promise<HostedCompileInput> {
  const view = project.snapshot();
  const input = project.toProjectInput(view);
  if (!input)
    return {
      ok: false,
      status: "incomplete_inputs",
      missing: [{ path: "", reason: view.duplicatePaths.length ? "Duplicate project paths" : "No compile entrypoint" }],
    };
  const files =
    view.binaryFiles?.filter((file) => !file.deleted) ?? [];
  return resolveHostedAssets(input,files,roomId,readAsset);
}

export async function resolveHostedAssets(
  input: ProjectInput, files: BinaryFileSnapshot[], roomId: string, readAsset?: HostedAssetReader,
): Promise<HostedCompileInput> {
  let total = 0;
  for (const file of files) {
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      (total += file.size) > MAX_HOSTED_COMPILE_ASSET_BYTES
    )
      return {
        ok: false,
        status: "incomplete_inputs",
        missing: [
          { path: file.path, reason: "Project asset input exceeds 4 MiB" },
        ],
      };
  }
  if (files.length && !readAsset)
    return {
      ok: false,
      status: "incomplete_inputs",
      missing: files.map((file) => ({
        path: file.path,
        reason: "Asset storage is not configured",
      })),
    };
  const deadline = AbortSignal.timeout(ASSETS_TIMEOUT_MS);
  /** The verified bytes, or the reason they are missing. */
  const fetchAsset = async (file: BinaryFileSnapshot) => {
    const own = AbortSignal.timeout(ASSET_TIMEOUT_MS);
    try {
      deadline.throwIfAborted();
      const bytes = await readAsset!(roomId, file, AbortSignal.any([deadline, own]));
      if (
        !bytes ||
        bytes.byteLength !== file.size ||
        createHash("sha256").update(bytes).digest("hex") !== file.hash
      )
        throw Error("Missing or invalid asset");
      return bytes;
    } catch {
      if (deadline.aborted) return "Asset retrieval timed out";
      return own.aborted
        ? "Asset not received from the server"
        : "Asset unavailable or integrity mismatch";
    }
  };
  const key = (file: BinaryFileSnapshot) => `${file.hash}:${file.size}`;
  const queue = [...new Map(files.map((file) => [key(file), file])).values()];
  const fetched = new Map<string, Uint8Array | string>();
  await Promise.all(
    Array.from({ length: CONCURRENT_ASSETS }, async () => {
      for (let file = queue.shift(); file; file = queue.shift())
        fetched.set(key(file), await fetchAsset(file));
    }),
  );
  const binaryFiles: NonNullable<ProjectInput["binaryFiles"]> = [],
    missing: { path: string; reason: string }[] = [];
  for (const file of files) {
    const result = fetched.get(key(file))!;
    if (typeof result === "string") missing.push({ path: file.path, reason: result });
    else binaryFiles.push({ path: file.path, bytes: result });
  }
  return missing.length
    ? { ok: false, status: "incomplete_inputs", missing }
    : {
        ok: true,
        input: { ...input, ...(binaryFiles.length ? { binaryFiles } : {}) },
      };
}

/** Uses the same registered-room authorization as the document socket, with expected hashes. */
export function createHostedAssetReader(syncUrl: string): HostedAssetReader {
  return async (roomId, file, signal) => {
    signal.throwIfAborted();
    let resolveBytes!: (bytes: Uint8Array) => void,
      rejectBytes!: (error: Error) => void;
    const received = new Promise<Uint8Array>((resolve, reject) => {
      resolveBytes = resolve;
      rejectBytes = reject;
    });
    const transport = new BlobTransport(
      () => {
        const socket = new WS(
          `${syncUrl}/${encodeURIComponent(roomId)}`,
          "galley-hosted-blob-v1",
        );
        socket.addEventListener("error", () => {}); // Never expose a capability-bearing URL.
        return socket as unknown as WebSocketLike;
      },
      {
        reconnect: false,
        requestRetryMs: 500,
        maxExpectedBytes: MAX_HOSTED_COMPILE_ASSET_BYTES,
        onBlob: async (blob) => {
          if (!signal.aborted) resolveBytes(blob.bytes);
        },
      },
    );
    const stop = () => rejectBytes(new Error("Asset retrieval interrupted"));
    signal.addEventListener("abort", stop, { once: true });
    try {
      transport.connect();
      if (!transport.request(file.hash, file.size)) return undefined;
      return await received;
    } finally {
      signal.removeEventListener("abort", stop);
      transport.disconnect();
    }
  };
}
