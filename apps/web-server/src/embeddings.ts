import type { Handler } from "hono";
import { logFailure, UpstreamError } from "./log-failure.js";

const MAX_INPUTS = 16;
const MAX_INPUT_CHARS = 4000;
// JSON escaping can use six bytes per UTF-16 code unit.
export const MAX_EMBEDDING_REQUEST_BYTES = 400 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_DIMENSIONS = 4096;

interface EmbeddingRoute {
  id: string;
  upstreamModel: string;
  revision?: string;
}

type EmbeddingPurpose = "query" | "document";

function isNomic(model: string): boolean {
  return /(?:^|\/)nomic-embed-text(?:-v[\d.]+)?(?::[\w.-]+)?$/i.test(model);
}

function embeddingPrefix(model: string, purpose: EmbeddingPurpose): string {
  if (isNomic(model)) {
    // https://huggingface.co/nomic-ai/nomic-embed-text-v1.5
    return purpose === "query" ? "search_query: " : "search_document: ";
  }
  if (/(?:^|\/)embeddinggemma(?:-2)?(?::[\w.-]+)?$/i.test(model)) {
    // https://gemma.ai/models/embeddinggemma/inference/
    return purpose === "query"
      ? "task: search result | query: "
      : "title: none | text: ";
  }
  return "";
}

async function readVectors(
  response: Response,
  count: number,
): Promise<number[][]> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing embedding response");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES)
        throw new Error("Embedding response is too large");
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }

  const data = (JSON.parse(chunks.join("")) as { data?: unknown } | null)?.data;
  if (!Array.isArray(data) || data.length !== count)
    throw new Error("Invalid embedding response");
  const embeddings = Array<number[]>(count);
  let dimensions: number | undefined;
  for (const raw of data as unknown[]) {
    const { index, embedding } = (raw ?? {}) as {
      index?: unknown;
      embedding?: unknown;
    };
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= count ||
      embeddings[index] !== undefined ||
      !Array.isArray(embedding) ||
      embedding.length === 0 ||
      embedding.length > MAX_DIMENSIONS ||
      (dimensions !== undefined && dimensions !== embedding.length) ||
      !embedding.every(
        (value: unknown) => typeof value === "number" && Number.isFinite(value),
      )
    ) {
      throw new Error("Invalid embedding vector");
    }
    dimensions = embedding.length;
    embeddings[index] = embedding;
  }
  return embeddings;
}

const ROUTES_KEPT_MS = 30_000;

export function createEmbeddingHandler(
  config: { baseUrl: string; token: string },
  readLocalRoutes: () => Promise<EmbeddingRoute[]>,
  request: typeof fetch,
): Handler {
  // Building a search index sends many batches in a row, so the routes are kept
  // for a moment. The gateway still confirms the route of every batch; anything
  // but its confirmed answer drops them.
  let kept: { routes: EmbeddingRoute[]; until: number } | undefined;
  return async (c) => {
    if (
      c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/json"
    ) {
      return c.json({ error: "Expected a JSON embedding request." }, 415);
    }
    let payload: { purpose?: unknown; input?: unknown } | null;
    try {
      const body = await c.req.arrayBuffer();
      if (body.byteLength > MAX_EMBEDDING_REQUEST_BYTES) {
        return c.json({ error: "The embedding request is too large." }, 413);
      }
      payload = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(body),
      );
    } catch {
      return c.json({ error: "Invalid embedding request." }, 400);
    }
    const purpose = payload?.purpose;
    const input = payload?.input;
    if (
      (purpose !== "query" && purpose !== "document") ||
      !Array.isArray(input) ||
      input.length === 0 ||
      input.length > MAX_INPUTS ||
      !input.every(
        (value: unknown): value is string =>
          typeof value === "string" &&
          value.length <= MAX_INPUT_CHARS &&
          value.trim().length > 0,
      )
    ) {
      return c.json(
        {
          error:
            "Send up to 16 nonempty texts of at most 4,000 characters for a query or document.",
        },
        400,
      );
    }

    try {
      const known =
        kept && Date.now() < kept.until
          ? kept
          : { until: Date.now() + ROUTES_KEPT_MS, routes: await readLocalRoutes() };
      kept = undefined;
      const { routes } = known;
      const model =
        routes.find((route) => isNomic(route.upstreamModel)) ?? routes[0];
      if (!model)
        return c.json(
          {
            error: "No local embedding model is available for project search.",
          },
          503,
        );
      if (c.req.raw.signal.aborted)
        return c.json({ error: "Search cancelled." }, 408);
      const prefix = embeddingPrefix(model.upstreamModel, purpose);
      const headers = new Headers({
        "content-type": "application/json",
        authorization: `Bearer ${config.token}`,
        "x-svincolo-require-locality": "local",
      });
      if (model.revision)
        headers.set("x-svincolo-expect-route-revision", model.revision);
      const response = await request(`${config.baseUrl}/v1/embeddings`, {
        method: "POST",
        body: JSON.stringify({
          model: model.id,
          input: input.map((value) => prefix + value),
        }),
        headers,
        redirect: "error",
        signal: AbortSignal.any([
          c.req.raw.signal,
          AbortSignal.timeout(45_000),
        ]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 409) {
          return c.json(
            {
              code: "embedding_route_changed",
              error: "The embedding model changed. Run the search again.",
            },
            409,
          );
        }
        if (response.status === 429) {
          return c.json(
            { error: "The embedding service is busy. Try again shortly." },
            429,
          );
        }
        throw new UpstreamError(`HTTP ${response.status}`, response.status);
      }
      const revision = response.headers.get("x-svincolo-route-revision");
      if (
        response.headers.get("x-svincolo-locality") !== "local" ||
        !revision ||
        !/^[a-f0-9]{64}$/.test(revision) ||
        (model.revision !== undefined && revision !== model.revision)
      ) {
        await response.body?.cancel();
        throw new UpstreamError("local embedding model not confirmed");
      }
      const embeddings = await readVectors(response, input.length);
      kept = known;
      return c.json({ model: model.id, revision, embeddings });
    } catch (error) {
      if (!c.req.raw.signal.aborted) logFailure("embedding request", error);
      return c.json(
        { error: "Could not get embeddings from Svincolo. Try again." },
        502,
      );
    }
  };
}
