import { readFileSync } from "node:fs";
import type { ManagedModel, ManagedModelCatalog } from "@galley/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { MiddlewareHandler } from "hono";
import {
  createEmbeddingHandler,
  MAX_EMBEDDING_REQUEST_BYTES,
} from "./embeddings.js";
import { readGeneratedImage } from "./generated-image.js";
import { logFailure, UpstreamError } from "./log-failure.js";

export interface ManagedProviderConfig {
  baseUrl: string;
  token: string;
}

const MAX_REQUEST_BYTES = 1024 * 1024;
const ROUTE_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const CATALOG_TTL_MS = 30_000;
type ModelApi = NonNullable<ManagedModel["api"]>;

export function readManagedProviderConfig(
  env: NodeJS.ProcessEnv,
): ManagedProviderConfig | undefined {
  const base = env.GALLEY_SVINCOLO_URL?.trim();
  const file = env.GALLEY_SVINCOLO_TOKEN_FILE?.trim();
  const inline = env.GALLEY_SVINCOLO_TOKEN?.trim();
  if (file && inline) throw new Error("Configure only one Svincolo token source");
  if (!base && !file && !inline) return;
  const token = file ? readFileSync(file, "utf8").trim() : inline;
  if (token && /\s/.test(token)) throw new Error("Expected one Svincolo caller token");
  if (!base || !token)
    throw new Error(
      "Managed AI requires GALLEY_SVINCOLO_URL and GALLEY_SVINCOLO_TOKEN or GALLEY_SVINCOLO_TOKEN_FILE",
    );
  const invalid = () =>
    new Error(
      "GALLEY_SVINCOLO_URL must be the HTTP(S) origin of the Svincolo service",
    );
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw invalid();
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw invalid();
  }
  if (!/^[!-~]+$/.test(token)) throw new Error("Invalid Svincolo caller token");
  return { baseUrl: url.origin, token };
}

interface CatalogModel extends ManagedModel {
  localEmbedding?: true;
  revision?: string;
}

interface SvincoloCatalog {
  models: CatalogModel[];
  partial: boolean;
}

function isTemporaryFailure(error: unknown): boolean {
  if (error instanceof UpstreamError)
    return [408, 500, 502, 503, 504].includes(error.status ?? 0);
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError") return true;
  const code = (error.cause as { code?: string } | undefined)?.code;
  return !!code && ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(code);
}

async function readCatalog(
  config: ManagedProviderConfig,
  kind: "openai" | "anthropic",
  request: typeof fetch,
  requireLocal = false,
): Promise<SvincoloCatalog> {
  const path = kind === "anthropic" ? "/anthropic/v1/models" : "/v1/models";
  const response = await request(`${config.baseUrl}${path}`, {
    headers: {
      authorization: `Bearer ${config.token}`,
      ...(requireLocal ? { "x-svincolo-require-locality": "local" } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new UpstreamError(`HTTP ${response.status}`, response.status);
  }
  const catalog = (await response.json()) as {
    data?: Array<{
      id?: unknown;
      upstream_model?: unknown;
      locality?: unknown;
      route_revision?: unknown;
      surfaces?: Record<string, unknown>;
    }>;
    svincolo?: { api_version?: unknown; partial?: unknown };
    has_more?: unknown;
  } | null;
  if (
    !Array.isArray(catalog?.data) ||
    catalog.svincolo?.api_version !== 1 ||
    (kind === "anthropic" && typeof catalog.has_more !== "boolean")
  ) {
    throw new UpstreamError("invalid model catalog");
  }
  const models: CatalogModel[] = [];
  for (const entry of catalog.data) {
    if (typeof entry?.id !== "string" || !ROUTE_ID.test(entry.id)) continue;
    const surfaces = entry.surfaces;
    let api: ModelApi | undefined;
    if (kind === "anthropic" && surfaces?.messages === "raw") api = "messages";
    if (kind === "openai") {
      if (surfaces?.responses === "raw") api = "responses";
      else if (surfaces?.chat === "raw") api = "chat/completions";
    }
    const upstreamModel =
      typeof entry.upstream_model === "string" &&
      entry.upstream_model.length <= 256
        ? entry.upstream_model
        : entry.id;
    const revision =
      typeof entry.route_revision === "string" &&
      /^[a-f0-9]{64}$/.test(entry.route_revision)
        ? entry.route_revision
        : undefined;
    models.push({
      id: entry.id,
      upstreamModel,
      ...(api ? { api } : {}),
      ...(kind === "openai" && surfaces?.images === "raw"
        ? { imageGeneration: true as const }
        : {}),
      ...(requireLocal &&
      entry.locality === "local" &&
      surfaces?.embeddings === "raw"
        ? { localEmbedding: true as const }
        : {}),
      ...(revision ? { revision } : {}),
    });
  }
  return { models, partial: catalog.svincolo.partial === true };
}

function catalogReader(config: ManagedProviderConfig, request: typeof fetch) {
  let cached: SvincoloCatalog | undefined;
  // Keep the last complete route bindings for comparison only. Never serve
  // a cached route in place of a failed or rejected discovery response.
  let bindings = new Map<string, CatalogModel>();
  let expiresAt = 0;
  let pending: Promise<SvincoloCatalog> | undefined;
  return async (refresh = false): Promise<SvincoloCatalog> => {
    if (pending) return pending;
    if (!refresh && cached && Date.now() < expiresAt) return cached;
    cached = undefined;
    pending = Promise.allSettled([
      readCatalog(config, "openai", request),
      readCatalog(config, "anthropic", request),
    ])
      .then(([first, second]) => {
        for (const result of [first, second]) {
          if (result.status === "rejected" && !isTemporaryFailure(result.reason))
            throw result.reason;
        }
        if (first.status === "rejected" && second.status === "rejected")
          throw first.reason;
        const missing: SvincoloCatalog = { models: [], partial: true };
        const openai = first.status === "fulfilled" ? first.value : missing;
        const anthropic = second.status === "fulfilled" ? second.value : missing;
        const partial = openai.partial || anthropic.partial;
        const models = new Map(openai.models.map((model) => [model.id, model]));
        for (const model of anthropic.models) {
          const existing = models.get(model.id);
          if (!existing?.api && model.api)
            models.set(model.id, { ...existing, ...model });
          else if (!existing) models.set(model.id, model);
        }
        if (partial) {
          for (const [id, model] of models) {
            const prior = bindings.get(id);
            if (prior && (
              prior.upstreamModel !== model.upstreamModel ||
              prior.revision !== model.revision ||
              (model.api && prior.api !== model.api) ||
              (model.imageGeneration && !prior.imageGeneration)
            )) models.delete(id);
          }
        } else {
          bindings = models;
        }
        cached = {
          models: [...models.values()].sort((a, b) => a.id.localeCompare(b.id)),
          partial,
        };
        expiresAt = Date.now() + CATALOG_TTL_MS;
        return cached;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

export function createManagedProviderRouter(
  config: ManagedProviderConfig,
  publicOrigin: string,
  readSessionUserId: (cookie: string | undefined) => Promise<string | null>,
  request: typeof fetch = fetch,
): Hono {
  const router = new Hono();
  const catalog = catalogReader(config, request);
  router.get("/", async (c) => {
    c.header("cache-control", "no-store");
    if ((await readSessionUserId(c.req.header("cookie"))) === null) {
      return c.json({ error: "Sign in again to load models." }, 401);
    }
    try {
      const { models, partial } = await catalog(true);
      const result: ManagedModelCatalog = {
        models: models.map(
          ({
            revision: _revision,
            localEmbedding: _localEmbedding,
            ...entry
          }) => entry,
        ),
        partial,
      };
      return c.json(result);
    } catch (error) {
      logFailure("model catalog", error);
      return c.json({ error: "Could not load models." }, 502);
    }
  });
  const requireModelSession =
    (bindAccount = false): MiddlewareHandler =>
    async (c, next) => {
      c.header("cache-control", "no-store");
      if (c.req.header("origin") !== publicOrigin) {
        return c.json({ error: { message: "Invalid request origin." } }, 403);
      }
      const userId = await readSessionUserId(c.req.header("cookie"));
      if (userId === null) {
        return c.json(
          { error: { message: "Sign in again to use this model." } },
          401,
        );
      }
      if (bindAccount && c.req.header("x-galley-expected-account") !== userId) {
        return c.json(
          {
            code: "account_changed",
            error:
              "Reload this tab or sign in again before searching projects.",
          },
          409,
        );
      }
      await next();
    };
  router.post(
    "/embeddings",
    requireModelSession(true),
    bodyLimit({
      maxSize: MAX_EMBEDDING_REQUEST_BYTES,
      onError: (c) =>
        c.json({ error: "The embedding request is too large." }, 413),
    }),
    createEmbeddingHandler(
      config,
      async () => {
        const { models } = await readCatalog(config, "openai", request, true);
        return models.filter((model) => model.localEmbedding);
      },
      request,
    ),
  );
  router.post(
    "/images",
    requireModelSession(),
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ error: "The image prompt is too large." }, 413),
    }),
    async (c) => {
      if (
        c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
      ) {
        return c.json({ error: "Expected a JSON image request." }, 415);
      }
      let id: string;
      let prompt: string;
      try {
        const body = await c.req.arrayBuffer();
        if (body.byteLength > 64 * 1024)
          return c.json({ error: "The image prompt is too large." }, 413);
        const input = JSON.parse(new TextDecoder().decode(body));
        id = input?.model;
        prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
        if (
          typeof id !== "string" ||
          !ROUTE_ID.test(id) ||
          !prompt ||
          prompt.length > 4000
        ) {
          return c.json(
            {
              error:
                "Choose an image model and enter a prompt of up to 4,000 characters.",
            },
            400,
          );
        }
      } catch {
        return c.json({ error: "Invalid image request." }, 400);
      }
      try {
        const model = (await catalog()).models.find(
          (entry) => entry.id === id && entry.imageGeneration,
        );
        if (!model)
          return c.json(
            { error: "This image model is no longer available." },
            404,
          );
        const headers = new Headers({
          "content-type": "application/json",
          authorization: `Bearer ${config.token}`,
        });
        if (model.revision)
          headers.set("x-svincolo-expect-route-revision", model.revision);
        const response = await request(
          `${config.baseUrl}/v1/images/generations`,
          {
            method: "POST",
            body: JSON.stringify({ model: id, prompt, n: 1 }),
            headers,
            redirect: "error",
            signal: AbortSignal.any([
              c.req.raw.signal,
              AbortSignal.timeout(305_000),
            ]),
          },
        );
        return await readGeneratedImage(response);
      } catch (error) {
        if (!c.req.raw.signal.aborted) logFailure("image request", error);
        return c.json(
          { error: "Could not get an image from Svincolo. Try again." },
          502,
        );
      }
    },
  );
  router.on(
    "POST",
    ["/forward/responses", "/forward/messages", "/forward/chat/completions"],
    requireModelSession(),
    bodyLimit({
      maxSize: MAX_REQUEST_BYTES,
      onError: (c) =>
        c.json({ error: { message: "The model request is too large." } }, 413),
    }),
    async (c) => {
      if (
        c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
      ) {
        return c.json(
          { error: { message: "Expected a JSON model request." } },
          415,
        );
      }
      let body: ArrayBuffer;
      let id: string;
      try {
        body = await c.req.arrayBuffer();
        if (body.byteLength > MAX_REQUEST_BYTES) {
          return c.json(
            { error: { message: "The model request is too large." } },
            413,
          );
        }
        id = JSON.parse(new TextDecoder().decode(body))?.model;
        if (typeof id !== "string" || !ROUTE_ID.test(id)) {
          return c.json({ error: { message: "Invalid model." } }, 400);
        }
      } catch {
        return c.json({ error: { message: "Invalid model request." } }, 400);
      }
      const api = c.req.path.split("/forward/").at(-1);
      let model: CatalogModel | undefined;
      try {
        model = (await catalog()).models.find((entry) => entry.id === id);
      } catch (error) {
        logFailure("model catalog", error);
        return c.json(
          {
            error: { message: "Could not check the model catalog. Try again." },
          },
          502,
        );
      }
      if (!model?.api || model.api !== api) {
        return c.json(
          {
            error: {
              message:
                "This model is no longer available. Choose a model in Settings.",
            },
          },
          404,
        );
      }
      const headers = new Headers({
        "content-type": "application/json",
        authorization: `Bearer ${config.token}`,
      });
      if (model.revision)
        headers.set("x-svincolo-expect-route-revision", model.revision);
      if (model.api === "messages") {
        const version = c.req.header("anthropic-version");
        const beta = c.req.header("anthropic-beta");
        if (version) headers.set("anthropic-version", version);
        if (beta) headers.set("anthropic-beta", beta);
      }
      try {
        const response = await request(`${config.baseUrl}/v1/${model.api}`, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.any([
            c.req.raw.signal,
            AbortSignal.timeout(300_000),
          ]),
        });
        const contentType = response.headers.get("content-type") ?? "";
        if (
          contentType.startsWith("application/json") ||
          contentType.startsWith("text/event-stream")
        ) {
          return new Response(response.body, {
            status: response.status,
            headers: {
              "content-type": contentType,
              "cache-control": "no-store",
            },
          });
        }
        await response.body?.cancel();
        logFailure("model request", response.status);
      } catch (error) {
        if (!c.req.raw.signal.aborted) logFailure("model request", error);
      }
      return c.json(
        { error: { message: "Could not reach the model service. Try again." } },
        502,
      );
    },
  );
  return router;
}
