import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InMemoryOidcLoginStateStore,
  InMemorySessionStore,
} from "@galley/auth/test-support";
import { describe, expect, it, vi } from "vitest";
import { createAuthRouter } from "./auth-router.js";
import { createWebServerApp } from "./index.js";
import { readManagedProviderConfig } from "./managed-provider.js";

const origin = "https://accapo.example.com";
const baseUrl = "http://private-router:8080";
const token = "fixture-caller-token";
const revision = "a".repeat(64);
const embeddingHeaders = {
  "x-svincolo-locality": "local",
  "x-svincolo-route-revision": revision,
};
const env = { GALLEY_SVINCOLO_URL: baseUrl, GALLEY_SVINCOLO_TOKEN: token };
const high = {
  id: "high",
  upstream_model: "claude-opus-5-5",
  surfaces: { chat: "managed", messages: "raw" },
  route_revision: revision,
};

async function setup() {
  const managedProvider = readManagedProviderConfig(env)!;
  const store = new InMemorySessionStore();
  const now = 1_700_000_000_000;
  const { id } = await store.create({
    userId: "user",
    createdAtMs: now,
    expiresAtMs: now + 60_000,
  });
  const { id: expiredId } = await store.create({
    userId: "old-user",
    createdAtMs: now - 60_000,
    expiresAtMs: now - 1,
  });
  const { id: differentAccountId } = await store.create({
    userId: "different-user",
    createdAtMs: now,
    expiresAtMs: now + 60_000,
  });
  const catalogs = {
    openai: [
      {
        id: "terra",
        upstream_model: "gpt-6.1-terra",
        surfaces: { responses: "raw" },
      },
      {
        id: "local-chat",
        upstream_model: "local-chat",
        surfaces: { chat: "raw" },
      },
      {
        id: "cover-art",
        upstream_model: "gpt-image",
        surfaces: { images: "raw" },
        route_revision: revision,
      },
      {
        id: "embeddings",
        upstream_model: "nomic-embed",
        surfaces: { embeddings: "raw" },
      },
      high,
    ],
    messages: [
      high,
      {
        ...high,
        id: "low",
        upstream_model: "claude-sonnet-5-5",
        surfaces: { chat: "managed", messages: "raw" },
      },
    ],
    unavailable: false,
    openaiStatus: 200,
    messagesStatus: 200,
  };
  const embeddingRoute = {
    id: "search-embeddings",
    upstream_model: "nomic-embed-text:latest",
    surfaces: { embeddings: "raw" },
    locality: "local",
    route_revision: revision,
  };
  const embeddings = {
    routes: [
      { ...embeddingRoute, id: "cloud-embeddings", locality: "cloud" },
      {
        ...embeddingRoute,
        id: "local-chat",
        surfaces: { embeddings: "unsupported" },
      },
      {
        ...embeddingRoute,
        id: "gemma",
        upstream_model: "embeddinggemma-2:270m",
      },
      embeddingRoute,
    ],
    response: () =>
      Response.json(
        {
          data: [
            { index: 1, embedding: [3, 4] },
            { index: 0, embedding: [1, 2] },
          ],
        },
        { headers: embeddingHeaders },
      ),
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/models")) {
      if (catalogs.unavailable) return Response.json({}, { status: 503 });
      const anthropic = path.startsWith("/anthropic/");
      const status = anthropic ? catalogs.messagesStatus : catalogs.openaiStatus;
      if (status !== 200) return Response.json({}, { status });
      const local =
        new Headers(init?.headers).get("x-svincolo-require-locality") ===
        "local";
      return Response.json({
        data: anthropic
          ? catalogs.messages
          : local
            ? embeddings.routes
            : catalogs.openai,
        svincolo: { api_version: 1, partial: false },
        ...(anthropic ? { has_more: false } : {}),
      });
    }
    if (path === "/v1/embeddings") return embeddings.response();
    if (path === "/v1/images/generations") {
      return Response.json({
        data: [
          {
            b64_json:
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          },
        ],
      });
    }
    return new Response("data: model output\n\n", {
      headers: {
        "content-type": "text/event-stream",
        "set-cookie": "upstream=private",
      },
    });
  });
  const app = createWebServerApp({
    files: { read: async () => null },
    managedProvider: { label: "Svincolo" },
    authRouter: createAuthRouter({
      config: {
        issuer: "https://login.example.com",
        clientId: "app",
        authorizationEndpoint: "https://login.example.com/auth",
        tokenEndpoint: "https://login.example.com/token",
        jwksUri: "https://login.example.com/jwks",
        redirectUri: `${origin}/auth/callback`,
      },
      sessionStore: store,
      loginStateStore: new InMemoryOidcLoginStateStore(),
      jwks: async () => {
        throw new Error("This test uses an existing session");
      },
      cookie: { name: "__Host-test-session" },
      managedProvider,
      now: () => now,
      fetch,
    }),
  });
  const root = `${origin}/auth/managed-models`;
  const cookie = `__Host-test-session=${id}`;
  const list = (session = cookie) =>
    app.request(root, { headers: { cookie: session } });
  const send = (
    api: string,
    model = "terra",
    overrides: Record<string, string> = {},
  ) =>
    app.request(`${root}/forward/${api}`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        ...overrides,
      },
      body: JSON.stringify({ model, input: "ping" }),
    });
  const image = (
    model: string,
    prompt: string,
    overrides: Record<string, string> = {},
  ) =>
    app.request(`${root}/images`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        ...overrides,
      },
      body: JSON.stringify({
        model,
        prompt,
        n: 10,
        response_format: "url",
        source: "unrelated",
      }),
    });
  const embed = (
    payload: unknown,
    overrides: Record<string, string> = {},
    expectedAccount: string | null = "user",
  ) =>
    app.request(`${root}/embeddings`, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/json",
        ...(expectedAccount !== null
          ? { "x-galley-expected-account": expectedAccount }
          : {}),
        ...overrides,
      },
      body: JSON.stringify(payload),
    });
  return {
    app,
    catalogs,
    fetch,
    list,
    send,
    image,
    embed,
    embeddings,
    expiredId,
    differentAccountId,
  };
}

describe("managed providers", () => {
  it.each(["openaiStatus", "messagesStatus"] as const)("limits routes during a transient %s failure and refreshes", async (family) => {
    const { list, send, catalogs } = await setup();
    const full = await (await list()).json();
    catalogs[family] = 503;
    const partial = await (await list()).json() as { partial: boolean; models: {id: string; api?: string}[] };
    expect(partial.partial).toBe(true);
    const healthy = family === "openaiStatus" ? "high" : "terra";
    const missing = family === "openaiStatus" ? "terra" : "high";
    const enabled = partial.models.filter(model => model.api).map(model => model.id);
    expect(enabled).toContain(healthy);
    expect(enabled).not.toContain(missing);
    expect((await send(healthy === "high" ? "messages" : "responses", healthy)).status).toBe(200);
    expect((await send(missing === "high" ? "messages" : "responses", missing)).status).not.toBe(200);
    catalogs[family] = 200;
    expect(await (await list()).json()).toEqual(full);
  });

  it("fails closed on account errors, invalid responses and two failures, even after warming the cache", async () => {
    const { list, send, catalogs, fetch } = await setup();
    expect((await list()).status).toBe(200);
    for (const status of [401, 403, 404, 429]) {
      catalogs.messagesStatus = status;
      expect((await list()).status).toBe(502);
      expect((await send("responses")).status).toBe(502);
    }
    catalogs.messagesStatus = 200;
    fetch.mockResolvedValueOnce(Response.json({ data: [] }));
    expect((await list()).status).toBe(502);
    catalogs.messagesStatus = 503;
    catalogs.openaiStatus = 504;
    expect((await list()).status).toBe(502);
  });

  it("logs why a managed request failed, without the token, the address or the prompt", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { list, send, embed, catalogs, fetch } = await setup();
      const refused = () =>
        Object.assign(new TypeError(`fetch failed ${baseUrl}`), { cause: { code: "ECONNREFUSED" } });
      await list();
      fetch.mockRejectedValueOnce(refused());
      expect((await send("responses")).status).toBe(502);
      fetch.mockRejectedValueOnce(refused());
      expect((await embed({ purpose: "query", input: ["PRIVATE_TEXT"] })).status).toBe(502);
      catalogs.openaiStatus = 401;
      expect((await list()).status).toBe(502);
      expect(log.mock.calls).toEqual([
        ["[galley/web-server] model request failed: TypeError ECONNREFUSED"],
        ["[galley/web-server] embedding request failed: TypeError ECONNREFUSED"],
        ["[galley/web-server] model catalog failed: HTTP 401"],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("withholds a route whose binding changes during degraded discovery", async () => {
    const { list, catalogs } = await setup();
    await list();
    catalogs.messagesStatus = 503;
    catalogs.openai[0]!.upstream_model = "replacement";
    const { models } = await (await list()).json() as { models: {id: string}[] };
    expect(models.map(model => model.id)).not.toContain("terra");
  });

  it("loads both live catalogs after sign-in and exposes no router credentials", async () => {
    const { app, fetch, list } = await setup();
    const config = await (await app.request("/config.js")).text();
    expect(config).toContain("Svincolo");
    expect(config).not.toContain(baseUrl);
    expect(config).not.toContain(token);
    expect((await list("")).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();

    const result = await list();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({
      partial: false,
      models: [
        { id: "cover-art", upstreamModel: "gpt-image", imageGeneration: true },
        { id: "embeddings", upstreamModel: "nomic-embed" },
        { id: "high", upstreamModel: "claude-opus-5-5", api: "messages" },
        {
          id: "local-chat",
          upstreamModel: "local-chat",
          api: "chat/completions",
        },
        { id: "low", upstreamModel: "claude-sonnet-5-5", api: "messages" },
        { id: "terra", upstreamModel: "gpt-6.1-terra", api: "responses" },
      ],
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${baseUrl}/v1/models`,
      `${baseUrl}/anthropic/v1/models`,
    ]);
    expect(() =>
      readManagedProviderConfig({
        ...env,
        GALLEY_SVINCOLO_URL: "file:///private",
      }),
    ).toThrow("HTTP(S) origin");
  });

  it("denies cross-origin, unsigned, expired and mismatched requests before inference", async () => {
    const { fetch, send, expiredId } = await setup();
    expect(
      (
        await send("responses", undefined, {
          origin: "https://other.example.com",
        })
      ).status,
    ).toBe(403);
    expect((await send("responses", undefined, { cookie: "" })).status).toBe(
      401,
    );
    expect(
      (
        await send("responses", undefined, {
          cookie: `__Host-test-session=${expiredId}`,
        })
      ).status,
    ).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
    expect((await send("responses", "high")).status).toBe(404);
    expect((await send("responses", "embeddings")).status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("uses the server-held credential and catalog revision and relays the stream", async () => {
    const { fetch, send } = await setup();
    const response = await send("messages", "high", {
      authorization: "Bearer user",
      "anthropic-version": "2023-06-01",
    });
    const [url, request] = fetch.mock.calls[2]!;
    const headers = new Headers(request?.headers);
    expect(url).toBe(`${baseUrl}/v1/messages`);
    expect(headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(headers.get("x-svincolo-expect-route-revision")).toBe(revision);
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    expect(headers.has("cookie")).toBe(false);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe("data: model output\n\n");
    expect((await send("chat/completions", "local-chat")).status).toBe(200);
    expect(fetch.mock.calls[3]?.[0]).toBe(`${baseUrl}/v1/chat/completions`);
  });

  it("refreshes the catalog so newly removed routes cannot be used", async () => {
    const { catalogs, fetch, list, send } = await setup();
    catalogs.unavailable = true;
    expect((await list()).status).toBe(502);
    catalogs.unavailable = false;
    expect((await list()).status).toBe(200);
    catalogs.openai = catalogs.openai.filter((model) => model.id !== "terra");
    expect((await list()).status).toBe(200);
    expect((await send("responses")).status).toBe(404);
    expect(
      fetch.mock.calls.every(([url]) => String(url).endsWith("/models")),
    ).toBe(true);
  });

  it("generates one image from the approved route and returns only raster bytes", async () => {
    const { fetch, image } = await setup();
    expect(
      (await image("cover-art", "A blue square", { cookie: "" })).status,
    ).toBe(401);
    expect(
      (
        await image("cover-art", "A blue square", {
          origin: "https://elsewhere.test",
        })
      ).status,
    ).toBe(403);
    expect((await image("cover-art", "")).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect((await image("terra", "A blue square")).status).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(2);
    const result = await image("cover-art", "A blue square");
    const [url, options] = fetch.mock.calls[2]!;
    expect(url).toBe(`${baseUrl}/v1/images/generations`);
    expect(
      new Headers(options?.headers).get("x-svincolo-expect-route-revision"),
    ).toBe(revision);
    expect(JSON.parse(String(options?.body))).toEqual({
      model: "cover-art",
      prompt: "A blue square",
      n: 1,
    });
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("image/png");
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await result.arrayBuffer()).slice(0, 4)).toEqual(
      new Uint8Array([137, 80, 78, 71]),
    );
  });
});

describe("managed embeddings", () => {
  const query = { purpose: "query", input: ["First", "Second"] };

  it("rejects unauthorized and malformed requests before discovery", async () => {
    const { embed, fetch, expiredId } = await setup();
    expect(
      (await embed(query, { origin: "https://elsewhere.test" })).status,
    ).toBe(403);
    expect((await embed(query, { cookie: "" })).status).toBe(401);
    expect(
      (await embed(query, { cookie: `__Host-test-session=${expiredId}` }))
        .status,
    ).toBe(401);
    expect((await embed(query, { "content-type": "text/plain" })).status).toBe(
      415,
    );
    for (const payload of [
      { input: ["query"] },
      { purpose: "query", input: "not a batch" },
      { purpose: "query", input: [" "] },
      { purpose: "query", input: Array(17).fill("text") },
      { purpose: "query", input: ["x".repeat(4001)] },
    ])
      expect((await embed(payload)).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects missing and stale account bindings before discovery", async () => {
    const { app, embed, fetch, differentAccountId } = await setup();
    const cookie = `__Host-test-session=${differentAccountId}`;
    const [missing, stale] = await Promise.all([
      embed(query, {}, null),
      embed(query, { cookie }),
    ]);
    for (const response of [missing, stale]) {
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        code: "account_changed",
        error: "Reload this tab or sign in again before searching projects.",
      });
    }
    expect(fetch).not.toHaveBeenCalled();

    const me = await app.request(`${origin}/auth/me`, { headers: { cookie } });
    expect(me.status).toBe(200);
    const { userId } = (await me.json()) as { userId: string };
    expect(userId).toBe("different-user");
    expect((await embed(query, { cookie }, userId)).status).toBe(200);
  });

  it("prefers Nomic, requires the local route revision, and restores input order", async () => {
    const { embed, fetch } = await setup();
    const response = await embed({
      ...query,
      model: "cloud-embeddings",
      dimensions: 512,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      model: "search-embeddings",
      revision,
      embeddings: [
        [1, 2],
        [3, 4],
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [catalogUrl, catalogRequest] = fetch.mock.calls[0]!;
    const [embedUrl, embedRequest] = fetch.mock.calls[1]!;
    expect(catalogUrl).toBe(`${baseUrl}/v1/models`);
    expect(
      new Headers(catalogRequest?.headers).get("x-svincolo-require-locality"),
    ).toBe("local");
    expect(embedUrl).toBe(`${baseUrl}/v1/embeddings`);
    const headers = new Headers(embedRequest?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(headers.get("x-svincolo-require-locality")).toBe("local");
    expect(headers.get("x-svincolo-expect-route-revision")).toBe(revision);
    expect(headers.has("cookie")).toBe(false);
    expect(headers.has("x-galley-expected-account")).toBe(false);
    expect(JSON.parse(String(embedRequest?.body))).toEqual({
      model: "search-embeddings",
      input: ["search_query: First", "search_query: Second"],
    });
  });

  it("reads the catalog once for the batches of one indexing run", async () => {
    const { embed, fetch, embeddings } = await setup();
    const now = vi.spyOn(Date, "now");
    const start = Date.now();
    const catalogReads = () =>
      fetch.mock.calls.filter(([url]) => String(url).endsWith("/models")).length;
    for (let batch = 0; batch < 3; batch++) expect((await embed(query)).status).toBe(200);
    expect(catalogReads()).toBe(1);
    // Each batch still asks for the revision it expects and for a local model.
    const sent = new Headers(fetch.mock.calls.at(-1)![1]!.headers);
    expect(sent.get("x-svincolo-expect-route-revision")).toBe(revision);
    expect(sent.get("x-svincolo-require-locality")).toBe("local");
    // An answer that is not a confirmed one drops the routes at once.
    const answer = embeddings.response;
    let reads = 1;
    for (const refused of [
      () => Response.json({}, { status: 409 }),
      () => Response.json({}, { status: 404 }),
      () =>
        Response.json({}, { headers: { ...embeddingHeaders, "x-svincolo-locality": "cloud" } }),
    ]) {
      embeddings.response = refused;
      expect((await embed(query)).status).not.toBe(200);
      expect(catalogReads()).toBe(reads);
      embeddings.response = answer;
      expect((await embed(query)).status).toBe(200);
      expect(catalogReads()).toBe(++reads);
    }
    // Steady use does not keep them longer than half a minute.
    for (const [after, expected] of [[20_000, reads], [31_000, reads + 1]] as const) {
      now.mockReturnValue(start + after);
      expect((await embed(query)).status).toBe(200);
      expect(catalogReads()).toBe(expected);
    }
    now.mockRestore();
  });

  it("formats documents for Nomic and falls back only to a local embedding model", async () => {
    const { embed, fetch, embeddings } = await setup();
    const document = { ...query, purpose: "document" };
    expect((await embed(document)).status).toBe(200);
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)).input).toEqual([
      "search_document: First",
      "search_document: Second",
    ]);
    embeddings.routes = embeddings.routes.filter(
      (route) => route.id !== "search-embeddings",
    );
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    expect((await embed(document)).status).toBe(200);
    expect(JSON.parse(String(fetch.mock.calls[3]?.[1]?.body))).toEqual({
      model: "gemma",
      input: ["title: none | text: First", "title: none | text: Second"],
    });
    embeddings.routes = embeddings.routes.filter(
      (route) => route.id !== "gemma",
    );
    now.mockReturnValue(Date.now() + 31_000);
    expect((await embed(document)).status).toBe(503);
    expect(fetch).toHaveBeenCalledTimes(5);
    now.mockRestore();
  });

  it.each([
    {
      data: [
        { index: 0, embedding: [1, 2] },
        { index: 0, embedding: [1, 2] },
      ],
    },
    {
      data: [
        { index: 0, embedding: [1, 2] },
        { index: 2, embedding: [1, 2] },
      ],
    },
    {
      data: [
        { index: 0, embedding: [1, 2] },
        { index: 1, embedding: [1] },
      ],
    },
    {
      data: [
        { index: 0, embedding: [1, 2] },
        { index: 1, embedding: [null, 2] },
      ],
    },
    { data: [{ index: 0, embedding: [1, 2] }] },
  ])("rejects malformed or partial vectors", async (payload) => {
    const { embed, embeddings } = await setup();
    embeddings.response = () =>
      Response.json(payload, { headers: embeddingHeaders });
    expect((await embed(query)).status).toBe(502);
  });

  it("rejects an oversized response and vectors without proof of a matching local route", async () => {
    const { embed, embeddings } = await setup();
    embeddings.response = () =>
      new Response(" ".repeat(2 * 1024 * 1024 + 1), {
        headers: embeddingHeaders,
      });
    expect((await embed(query)).status).toBe(502);
    embeddings.response = () =>
      Response.json(
        {},
        { headers: { ...embeddingHeaders, "x-svincolo-locality": "cloud" } },
      );
    expect((await embed(query)).status).toBe(502);
    embeddings.response = () =>
      Response.json(
        {},
        {
          headers: {
            ...embeddingHeaders,
            "x-svincolo-route-revision": "b".repeat(64),
          },
        },
      );
    expect((await embed(query)).status).toBe(502);
    embeddings.response = () =>
      Response.json({ error: "private upstream details" }, { status: 409 });
    const changed = await embed(query);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({
      code: "embedding_route_changed",
      error: "The embedding model changed. Run the search again.",
    });
  });
});

it("reads one mounted caller token and rejects ambiguous configuration", () => {
  const dir = mkdtempSync(join(tmpdir(), "accapo-router-"));
  try {
    const file = join(dir, "caller");
    const mounted = { GALLEY_SVINCOLO_URL: baseUrl, GALLEY_SVINCOLO_TOKEN_FILE: file };
    expect(readManagedProviderConfig({})).toBeUndefined();
    expect(() => readManagedProviderConfig(mounted)).toThrow();
    writeFileSync(file, token + "\n");
    expect(readManagedProviderConfig(mounted)).toEqual({baseUrl, token});
    expect(() => readManagedProviderConfig({...mounted, ...env})).toThrow(/only one/);
    for (const invalid of ["  ", "first\nsecond"]) {
      writeFileSync(file, invalid);
      expect(() => readManagedProviderConfig(mounted)).toThrow();
    }
  } finally {
    rmSync(dir, {recursive: true});
  }
});
