import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GALLEY_UPSTREAM_HEADER } from "@galley/shared";
import { createProxyHandler, loadUpstreams } from "./index.js";

const UPSTREAMS = loadUpstreams({
  UPSTREAM_OPENAI_URL: "https://api.openai.com/v1",
  UPSTREAM_OPENAI_AUTH_HEADER: "Authorization",
  UPSTREAM_OPENAI_KEY: "Bearer sk-secret-123",
  UPSTREAM_ANTHROPIC_URL: "https://api.anthropic.com/v1",
  UPSTREAM_ANTHROPIC_AUTH_HEADER: "x-api-key",
  UPSTREAM_ANTHROPIC_KEY: "sk-ant-secret-456",
});

const ORIGINS = ["http://localhost:5173"];

function app() {
  return createProxyHandler(UPSTREAMS, { allowedOrigins: ORIGINS });
}

describe("loadUpstreams", () => {
  it("parses UPSTREAM_<ID>_* triples and lowercases the id", () => {
    expect(UPSTREAMS.get("openai")).toEqual({
      id: "openai",
      url: "https://api.openai.com/v1",
      authHeader: "Authorization",
      key: "Bearer sk-secret-123",
    });
    expect(UPSTREAMS.get("anthropic")?.authHeader).toBe("x-api-key");
  });

  it("defaults the auth header and skips entries without a URL", () => {
    const m = loadUpstreams({ UPSTREAM_LOCAL_URL: "http://localhost:11434", UPSTREAM_NOPE_KEY: "x" });
    expect(m.get("local")).toEqual({
      id: "local",
      url: "http://localhost:11434",
      authHeader: "Authorization",
      key: "",
    });
    expect(m.has("nope")).toBe(false);
  });
});

describe("createProxyHandler — forwarding", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("data: hello\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("injects the server-side key and preserves the API subpath", async () => {
    const res = await app().request("/forward/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer client-should-be-dropped",
        [GALLEY_UPSTREAM_HEADER]: "openai",
      },
      body: '{"model":"gpt-4o"}',
    });
    expect(res.status).toBe(200);

    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const sent = new Headers(init.headers);
    // The injected key replaces the client's authorization.
    expect(sent.get("authorization")).toBe("Bearer sk-secret-123");
    // The selector header is not forwarded upstream.
    expect(sent.has(GALLEY_UPSTREAM_HEADER)).toBe(false);
  });

  it("forwards anthropic-version and swaps the placeholder x-api-key for the real key", async () => {
    const res = await app().request("/forward/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": "proxy-injected",
        [GALLEY_UPSTREAM_HEADER]: "anthropic",
      },
      body: '{"model":"claude-haiku-4-5"}',
    });
    expect(res.status).toBe(200);

    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const sent = new Headers(init.headers);
    expect(sent.get("anthropic-version")).toBe("2023-06-01");
    expect(sent.get("x-api-key")).toBe("sk-ant-secret-456");
  });

  it("streams the upstream response body through verbatim", async () => {
    const res = await app().request("/forward/chat/completions", {
      method: "POST",
      headers: { [GALLEY_UPSTREAM_HEADER]: "openai", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(await res.text()).toBe("data: hello\n\n");
  });

  it("preserves query strings on the forwarded path", async () => {
    await app().request("/forward/models?limit=5", {
      method: "GET",
      headers: { [GALLEY_UPSTREAM_HEADER]: "openai" },
    });
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.openai.com/v1/models?limit=5");
  });
});

describe("createProxyHandler — SSRF / no client-supplied URL", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope")));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("refuses an unknown upstream id with 400 and never calls fetch", async () => {
    const res = await app().request("/forward/x", {
      method: "POST",
      headers: { [GALLEY_UPSTREAM_HEADER]: "evil" },
      body: "{}",
    });
    expect(res.status).toBe(400);
    expect(fetch as unknown as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it("treats a client-supplied URL as an unknown id (no open relay)", async () => {
    const res = await app().request("/forward/x", {
      method: "POST",
      headers: { [GALLEY_UPSTREAM_HEADER]: "http://169.254.169.254/latest/meta-data" },
      body: "{}",
    });
    expect(res.status).toBe(400);
    expect(fetch as unknown as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it("refuses when no upstream header is present", async () => {
    const res = await app().request("/forward/x", { method: "POST", body: "{}" });
    expect(res.status).toBe(400);
  });
});

describe("createProxyHandler — refuses upstream redirects", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns 502 on an upstream 302 and never leaks the Location target", async () => {
    const leakedHost = "http://internal.svc.cluster.local/secret";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 302, headers: { location: leakedHost } })),
    );
    const res = await app().request("/forward/chat/completions", {
      method: "POST",
      headers: { [GALLEY_UPSTREAM_HEADER]: "openai", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(502);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).not.toContain(leakedHost);
  });
});

describe("createProxyHandler — CORS allowlist", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok")));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reflects an allowed origin", async () => {
    const res = await app().request("/forward/x", {
      method: "POST",
      headers: { origin: "http://localhost:5173", [GALLEY_UPSTREAM_HEADER]: "openai" },
      body: "{}",
    });
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });

  it("lets the Anthropic SDK's headers through the preflight", async () => {
    const requested = ["anthropic-version", "content-type", "x-api-key", GALLEY_UPSTREAM_HEADER];
    const res = await app().request("/forward/messages", {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "POST",
        "access-control-request-headers": requested.join(","),
      },
    });
    const allowed = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase().split(/\s*,\s*/);
    for (const h of requested) expect(allowed).toContain(h);
  });

  it("allows the Responses SDK headers for a configured origin before the bearer gate", async () => {
    const proxy = createProxyHandler(UPSTREAMS, { allowedOrigins: ORIGINS, accessToken: "proxy-token" });
    const requested = ["authorization", "content-type", GALLEY_UPSTREAM_HEADER];
    const preflight = (origin: string) => proxy.request("/forward/responses", {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": requested.join(","),
      },
    });

    const allowed = await preflight("http://localhost:5173");
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const headers = (allowed.headers.get("access-control-allow-headers") ?? "").toLowerCase().split(/\s*,\s*/);
    for (const header of requested) expect(headers).toContain(header);

    const denied = await preflight("http://evil.example");
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not authorize a disallowed origin", async () => {
    const res = await app().request("/forward/x", {
      method: "POST",
      headers: { origin: "http://evil.example", [GALLEY_UPSTREAM_HEADER]: "openai" },
      body: "{}",
    });
    expect(res.headers.get("access-control-allow-origin")).not.toBe("http://evil.example");
  });
});

describe("createProxyHandler — never logs secrets or bodies", () => {
  it("keeps keys and request bodies out of all console output", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok")));
    try {
      await app().request("/forward/chat/completions", {
        method: "POST",
        headers: { [GALLEY_UPSTREAM_HEADER]: "openai", "content-type": "application/json" },
        body: '{"secretPrompt":"my private document"}',
      });
      const logged = spies.flatMap((s) => s.mock.calls.flat()).join(" ");
      expect(logged).not.toContain("sk-secret-123");
      expect(logged).not.toContain("my private document");
    } finally {
      vi.unstubAllGlobals();
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe("createProxyHandler — optional bearer gate", () => {
  const TOKEN = "s3cret-edge-token";
  function gatedApp() {
    return createProxyHandler(UPSTREAMS, { allowedOrigins: ORIGINS, accessToken: TOKEN });
  }
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("refuses /forward with 401 when the gate is set and no bearer is presented", async () => {
    const res = await gatedApp().request("/forward/chat/completions", {
      method: "POST",
      headers: { [GALLEY_UPSTREAM_HEADER]: "openai", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(fetch).not.toHaveBeenCalled(); // refused BEFORE the upstream key is injected
  });

  it("refuses 401 on a wrong bearer (no upstream call, key never injected)", async () => {
    const res = await gatedApp().request("/forward/chat/completions", {
      method: "POST",
      headers: {
        [GALLEY_UPSTREAM_HEADER]: "openai",
        authorization: "Bearer not-the-token",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("forwards on the correct bearer, and the gate token is NOT sent upstream", async () => {
    const res = await gatedApp().request("/forward/chat/completions", {
      method: "POST",
      headers: {
        [GALLEY_UPSTREAM_HEADER]: "openai",
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(res.status).toBe(200);
    const [, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    // The injected upstream key replaces the gate bearer — the token never leaks.
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer sk-secret-123");
  });

  it("is OFF by default: no bearer required when accessToken is unset", async () => {
    const res = await app().request("/forward/chat/completions", {
      method: "POST",
      headers: { [GALLEY_UPSTREAM_HEADER]: "openai", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
  });
});

describe("createProxyHandler — real upstream", () => {
  const seen: { headers: IncomingHttpHeaders; body: string }[] = [];
  let server: Server;
  let url: string;
  let answer: (res: ServerResponse) => void;
  let closed: Promise<void>;
  let started: Promise<void>;

  beforeEach(async () => {
    seen.length = 0;
    let begin!: () => void;
    let end!: () => void;
    started = new Promise((resolve) => (begin = resolve));
    closed = new Promise((resolve) => (end = resolve));
    server = createServer((req, res) => {
      res.once("close", end);
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ headers: req.headers, body });
        begin();
        answer(res);
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    server.close();
    vi.restoreAllMocks();
  });

  const send = (init: RequestInit = {}) =>
    createProxyHandler(
      loadUpstreams({ UPSTREAM_LOCAL_URL: url, UPSTREAM_LOCAL_KEY: "Bearer sk-secret" }),
      { allowedOrigins: ORIGINS },
    ).request("/forward/messages", {
      method: "POST",
      body: "{}",
      ...init,
      headers: {
        [GALLEY_UPSTREAM_HEADER]: "local",
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  it("forwards only what the model API needs and drops the provider's cookies", async () => {
    answer = (res) => res.setHeader("set-cookie", "tracker=1").setHeader("x-request-id", "r1").end("ok");
    const res = await send({
      headers: {
        cookie: "session=private",
        "x-forwarded-for": "192.0.2.7",
        forwarded: "for=192.0.2.7",
        "x-real-ip": "192.0.2.7",
        "proxy-authorization": "Basic private",
        "x-api-key": "client-key",
        "anthropic-version": "2023-06-01",
        "openai-project": "p1",
      },
    });
    expect(await res.text()).toBe("ok");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-request-id")).toBe("r1");
    expect(seen[0]!.body).toBe("{}");
    expect(seen[0]!.headers).toMatchObject({
      authorization: "Bearer sk-secret",
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      "openai-project": "p1",
    });
    for (const name of ["cookie", "x-forwarded-for", "forwarded", "x-real-ip", "proxy-authorization", "x-api-key", GALLEY_UPSTREAM_HEADER])
      expect(seen[0]!.headers, name).not.toHaveProperty(name);
  });

  it("stops the upstream request when the client cancels, and does not call that a failure", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answer = () => {}; // never answers
    const client = new AbortController();
    const res = send({ signal: client.signal });
    await started;
    client.abort();
    await closed;
    expect((await res).status).toBe(408);
    expect(log).not.toHaveBeenCalled();
  });

  it("logs which upstream failed and why, without its address or key", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answer = (res) => res.writeHead(307, { location: "http://internal.example/" }).end("moved");
    expect((await send()).status).toBe(502);
    server.closeAllConnections();
    server.close();
    await once(server, "close");
    expect((await send()).status).toBe(502);
    expect(log.mock.calls).toEqual([
      ["[galley/proxy] upstream local redirected: HTTP 307"],
      ["[galley/proxy] upstream local failed: ECONNREFUSED"],
    ]);
  });

  it("lets a running answer finish after a stop signal", async () => {
    let upstream!: ServerResponse;
    answer = (res) => {
      upstream = res;
      res.writeHead(200, { "content-type": "text/event-stream" }).write("first ");
    };
    const free = createServer().listen(0, "127.0.0.1");
    await once(free, "listening");
    const { port } = free.address() as AddressInfo;
    free.close();
    await once(free, "close");
    const path = (relative: string) => new URL(relative, import.meta.url);
    const child = spawn(
      process.execPath,
      // The command the deployments use: one process, so the signal reaches the service.
      ["--import", path("../node_modules/tsx/dist/loader.mjs").href, fileURLToPath(path("./server.ts"))],
      {
        env: { ...process.env, PORT: String(port), UPSTREAM_LOCAL_URL: url, UPSTREAM_LOCAL_KEY: "k" },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    try {
      const exit = once(child, "exit");
      const base = `http://127.0.0.1:${port}`;
      await vi.waitFor(async () => expect((await fetch(`${base}/readyz`)).status).toBe(200), 10_000);
      const res = await fetch(`${base}/forward/messages`, {
        method: "POST",
        body: "{}",
        headers: { [GALLEY_UPSTREAM_HEADER]: "local", connection: "close" },
      });
      const text = res.text();
      child.kill("SIGTERM");
      await vi.waitFor(() => expect(fetch(`${base}/readyz`)).rejects.toThrow());
      upstream.end("last");
      expect(await text).toBe("first last");
      expect(await exit).toEqual([0, null]);
    } finally {
      child.kill("SIGKILL");
    }
  });
});

it("reports not ready while draining, and stays alive", async () => {
  let draining = false;
  const proxy = createProxyHandler(UPSTREAMS, { allowedOrigins: ORIGINS, isDraining: () => draining });
  expect((await proxy.request("/readyz")).status).toBe(200);
  draining = true;
  expect((await proxy.request("/readyz")).status).toBe(503);
  expect((await proxy.request("/healthz")).status).toBe(200);
});
