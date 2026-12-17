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
  const signal = AbortSignal.timeout(10_000),
    cache = new Map<string, Uint8Array>();
  const binaryFiles: NonNullable<ProjectInput["binaryFiles"]> = [],
    missing: { path: string; reason: string }[] = [];
  for (const file of files) {
    let bytes = cache.get(file.hash);
    try {
      signal.throwIfAborted();
      bytes ??= await readAsset!(roomId, file, signal);
      if (
        !bytes ||
        bytes.byteLength !== file.size ||
        createHash("sha256").update(bytes).digest("hex") !== file.hash
      )
        throw Error("Missing or invalid asset");
      cache.set(file.hash, bytes);
      binaryFiles.push({ path: file.path, bytes });
    } catch {
      missing.push({
        path: file.path,
        reason: signal.aborted
          ? "Asset retrieval timed out"
          : "Asset unavailable or integrity mismatch",
      });
    }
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
