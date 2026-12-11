/** A Response that may expose a web body stream (typed loosely for fakes). */
export type ResponseLike = Response & {
  body?: ReadableStream<Uint8Array> | null;
};

/** Best-effort cancel of a response body stream (never throws). */
export async function cancelBody(res: ResponseLike): Promise<void> {
  const body = res.body;
  if (body && typeof body.cancel === "function") {
    try {
      await body.cancel();
    } catch {
      /* already errored/locked — nothing to drain */
    }
  }
}

export type CappedRead =
  | { ok: true; text: string }
  | { ok: false; kind: "too-large" | "unreadable" };

/**
 * Read a response body WITHOUT ever buffering more than `cap` bytes. When a
 * web stream is available we count bytes per chunk and `reader.cancel()` the
 * instant the running total exceeds the cap — a hostile chunked/length-lying
 * upstream can therefore exhaust at most `cap` memory, not ours. Chunks are
 * only decoded once the whole body is known to be under the cap. For
 * Response-likes WITHOUT a body stream (minimal fakes, exotic polyfills) we
 * fall back to `text()` + a post-read length check.
 */
export async function readTextCapped(
  res: ResponseLike,
  cap: number,
): Promise<CappedRead> {
  const body = res.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > cap) {
          // Cancel IMMEDIATELY — do not pull (or buffer) the rest of the body.
          try {
            await reader.cancel();
          } catch {
            /* ignore */
          }
          return { ok: false, kind: "too-large" };
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, kind: "unreadable" };
    }
    const buf = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      buf.set(c, at);
      at += c.byteLength;
    }
    try {
      return { ok: true, text: new TextDecoder().decode(buf) };
    } catch {
      return { ok: false, kind: "unreadable" };
    }
  }
  // Fallback (no stream): post-read check only — fakes/polyfills are trusted
  // test infrastructure, not the hostile-upstream path.
  let text: string;
  try {
    text = await res.text();
  } catch {
    return { ok: false, kind: "unreadable" };
  }
  if (text.length > cap) return { ok: false, kind: "too-large" };
  return { ok: true, text };
}
