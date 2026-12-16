import { resolveTransport, type ResolvedTransport } from "@galley/agent";
import type { ProviderConfig } from "@galley/shared";
import { MAX_UPLOAD_FILE_BYTES } from "./binary-upload.js";

export interface DirectImageProvider extends ResolvedTransport {
  model: string;
}

export function directImageProvider(
  config: ProviderConfig | null,
): DirectImageProvider | null {
  if (
    config?.kind !== "openai-compatible" ||
    config.transport?.mode !== "direct" ||
    typeof config.imageModel !== "string"
  )
    return null;
  const model = config.imageModel.trim();
  return model ? { ...resolveTransport(config), model } : null;
}

const MAX_BASE64_CHARS = Math.ceil(MAX_UPLOAD_FILE_BYTES / 3) * 4;
const MAX_RESPONSE_BYTES = MAX_BASE64_CHARS + 128 * 1024;
const PNG_HEADER = [137, 80, 78, 71, 13, 10, 26, 10];

function rasterType(
  bytes: Uint8Array,
): { type: string; extension: string } | null {
  if (PNG_HEADER.every((byte, index) => bytes[index] === byte))
    return { type: "image/png", extension: "png" };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return { type: "image/jpeg", extension: "jpg" };
  if (
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  )
    return { type: "image/webp", extension: "webp" };
  return null;
}

/** Limit the response stream before buffering JSON, including chunked replies. */
async function readDirectImage(response: Response): Promise<File> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing image response");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES)
        throw new Error("Image response too large");
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }

  const encoded = JSON.parse(chunks.join(""))?.data?.[0]?.b64_json;
  if (
    typeof encoded !== "string" ||
    encoded.length > MAX_BASE64_CHARS ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  )
    throw new Error("Missing embedded image bytes");
  const decoded = atob(encoded);
  if (decoded.length > MAX_UPLOAD_FILE_BYTES)
    throw new Error("Image too large");
  const image = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    image[index] = decoded.charCodeAt(index);
  }
  const raster = rasterType(image);
  if (!raster) throw new Error("Unsupported generated image format");
  return new File([image], `generated-image.${raster.extension}`, {
    type: raster.type,
  });
}

export async function generateDirectImage(
  provider: DirectImageProvider,
  prompt: string,
  signal: AbortSignal,
): Promise<File> {
  let endpoint: URL;
  try {
    endpoint = new URL(provider.baseUrl);
    if (
      (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") ||
      endpoint.username ||
      endpoint.password
    )
      throw new Error("Invalid image endpoint");
  } catch {
    throw new Error("Check the provider’s base URL in AI settings.");
  }
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/images/generations`;
  endpoint.hash = "";
  const deadline = AbortSignal.timeout(315_000);
  const legacyDallE =
    provider.model === "dall-e-2" || provider.model === "dall-e-3";

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { ...provider.headers, "content-type": "application/json" },
    body: JSON.stringify({
      model: provider.model,
      prompt,
      ...(legacyDallE ? { response_format: "b64_json" } : {}),
    }),
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: AbortSignal.any([signal, deadline]),
  }).catch(() => {
    if (deadline.aborted)
      throw new Error("Image generation timed out. Try again.");
    throw new Error(
      "Could not reach the image endpoint. Check your connection settings.",
    );
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403)
      throw new Error(
        "The provider denied the image request. Check the API key and model access.",
      );
    if (response.status === 429)
      throw new Error("Image generation is busy. Try again shortly.");
    if (response.status === 400 || response.status === 404)
      throw new Error(
        "The provider rejected the image request. Check the image model or try a different description.",
      );
    throw new Error("The provider could not generate an image. Try again.");
  }
  return readDirectImage(response).catch(() => {
    if (deadline.aborted)
      throw new Error("Image generation timed out. Try again.");
    throw new Error(
      "The provider did not return a usable PNG, JPEG, or WebP image.",
    );
  });
}
