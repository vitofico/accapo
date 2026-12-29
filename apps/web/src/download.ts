/**
 * Byte-download helpers (#19.3) — the one home for the "turn export bytes into
 * a browser download" dance the exports share.
 *
 * `toPlainArrayBuffer` is PURE (unit-tested in the node gate): it copies a
 * Uint8Array into a fresh, plain ArrayBuffer so the BlobPart isn't typed over
 * the SharedArrayBuffer union (strict lib's Uint8Array<ArrayBufferLike>).
 */

/** Copy `bytes` into a fresh, plain (non-shared) ArrayBuffer. */
export function toPlainArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

/** A project name made safe as the start of a downloaded file's name. */
export function fileStem(name: string | undefined, fallback = "document"): string {
  return (
    (name ?? "")
      .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-")
      .replace(/^[.-]+|[.-]+$/g, "") || fallback
  );
}

/** Trigger a browser download of `bytes` as `filename` (user-gesture path). */
export function downloadBytes(
  bytes: Uint8Array,
  filename: string,
  type = "application/x-tar",
): void {
  const blob = new Blob([toPlainArrayBuffer(bytes)], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // The browser reads the blob after click() returns. Revoking the URL in the
  // same tick gives an empty or failed download in some engines.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
