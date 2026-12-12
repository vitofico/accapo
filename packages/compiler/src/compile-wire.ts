import type { CompileInput, CompileInputWire } from "@galley/shared";
import { bytesToBase64 } from "./base64.js";

export interface ServerLimits {
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
  maxRequestBytes: number;
}

export function readServerLimits(data: unknown): ServerLimits | undefined {
  const limits = (data as {limits?: ServerLimits} | null)?.limits;
  if (limits && [limits.maxFiles,limits.maxFileBytes,limits.maxTotalBytes,limits.maxRequestBytes]
      .every(n=>Number.isSafeInteger(n) && n > 0)) return limits;
  return undefined;
}

/** JSON escapes Unicode and control characters. Count the exact UTF-8 envelope
 * with empty binary payloads, then add encoded lengths without allocating them. */
export function preflightCompile(op: string, input: CompileInput, caps: ServerLimits) {
  const encoder = new TextEncoder();
  const files = typeof input === "string" ? [{path:"main.typ",text:input}] : input.files;
  const assets = typeof input === "string" ? [] : input.binaryFiles ?? [];
  if (files.length + assets.length > caps.maxFiles)
    throw new Error(`The compile server accepts at most ${caps.maxFiles} files.`);
  let total = 0, payload = 0;
  const add = (path: string, bytes: number) => {
    if (bytes > caps.maxFileBytes) throw new Error(`${path} exceeds the server limit of ${caps.maxFileBytes} bytes per file.`);
    total += bytes;
    if (total > caps.maxTotalBytes) throw new Error(`Adding ${path} exceeds the server's project size limit.`);
  };
  for (const file of files) add(file.path,encoder.encode(file.text).length);
  for (const asset of assets) {
    add(asset.path,asset.bytes.byteLength);
    payload += 4 * Math.ceil(asset.bytes.byteLength / 3);
  }
  const skeleton = typeof input === "string" || !input.binaryFiles ? input :
    {...input,binaryFiles:assets.map(({path})=>({path,base64:""}))};
  if (payload + encoder.encode(JSON.stringify({op,input:skeleton})).length > caps.maxRequestBytes)
    throw new Error(`Encoded project exceeds the server request limit of ${caps.maxRequestBytes} bytes. Reduce the project size before compiling remotely.`);
}

/** Text-only requests retain their original wire shape. */
export function encodeCompileInput(input: CompileInput): CompileInputWire {
  if (typeof input === "string") return input;
  const { binaryFiles, ...text } = input;
  return {
    ...text,
    ...(binaryFiles === undefined
      ? {}
      : {
          binaryFiles: binaryFiles.map(({ path, bytes }) => ({
            path,
            base64: bytesToBase64(bytes),
          })),
        }),
  };
}
