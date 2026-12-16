import { Buffer } from "node:buffer";

// A single generated raster must fit inside Accapo's 32 MiB asset limit.
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_RESPONSE_BYTES = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 128 * 1024;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export async function readGeneratedImage(
  response: Response,
): Promise<Response> {
  if (!response.ok) {
    await response.body?.cancel();
    const message =
      response.status === 429
        ? "Image generation is busy. Try again shortly."
        : response.status === 400
          ? "Svincolo could not use this prompt. Try a different description."
          : "Svincolo could not generate an image. Try again.";
    return Response.json(
      { error: message },
      { status: response.status === 429 ? 429 : 502 },
    );
  }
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
        throw new Error("Image response is too large");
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
    !encoded ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  ) {
    throw new Error("Image response did not contain embedded bytes");
  }
  const image = Buffer.from(encoded, "base64");
  if (image.length > MAX_IMAGE_BYTES) throw new Error("Image is too large");
  const mime = image.subarray(0, 8).equals(PNG_HEADER)
    ? "image/png"
    : image[0] === 255 && image[1] === 216 && image[2] === 255
      ? "image/jpeg"
      : image.toString("ascii", 0, 4) === "RIFF" &&
          image.toString("ascii", 8, 12) === "WEBP"
        ? "image/webp"
        : undefined;
  if (!mime) throw new Error("Unsupported generated image format");
  return new Response(new Uint8Array(image), {
    headers: { "content-type": mime, "cache-control": "no-store" },
  });
}
