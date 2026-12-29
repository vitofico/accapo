import { errorClass, SERVER_VERSION } from "../catalog.js";
/**
 * The hosted connector's HTTP surface (ADR-0033): an MCP endpoint at `/mcp`
 * that works with no Galley tab open.
 *
 * STATELESS. Every POST is authenticated, served by a fresh MCP server and
 * transport, and forgotten: no session id, no stream held open, nothing kept
 * between calls. That is what lets a revoked token or a disconnected project
 * stop working on the very next request.
 *
 * THE CREDENTIAL is a connector token, accepted in two places because clients
 * differ in what they can send:
 *   - `Authorization: Bearer gly_…` at `/mcp` (clients that can set a header);
 *   - the URL path, `/mcp/gly_…` (chat clients that take only an address).
 * With the second form the whole address is the secret. This service never
 * logs a request line, and answers `Referrer-Policy: no-referrer`.
 */
import { createOperationMetrics, operationalResponse, type OperationalEndpoints } from "@galley/persistence";
import { Hono, type Context } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { ConnectedProject } from "@galley/auth";
import { isConnectorToken } from "@galley/shared";
import type { CompileService } from "../compile-client.js";
import type { HostedAssetReader } from "./compile-assets.js";
import type { HostedHistory } from "./history.js";
import type { AutoApply } from "./auto-apply.js";
import type { ProjectRunner } from "./room.js";
import { registerHostedTools } from "./tools.js";

/** An MCP request is small JSON; a write carries at most a few files. */
export const MAX_REQUEST_BYTES = 1024 * 1024;
/** Calls served at once. Each one holds a websocket and a project replica. */
export const DEFAULT_MAX_CONCURRENT = 8;
/** Calls that may wait for a free place, and for how long, before they are told to retry. */
export const DEFAULT_MAX_WAITING = 16;
export const DEFAULT_MAX_WAIT_MS = 2_000;

/** The token records cannot be read, so nobody can be admitted or refused for good. */
export class CredentialStoreError extends Error {}

export interface ConnectorAppDeps {
  /**
   * Resolve a well-formed token to its owner, or null when it is not valid.
   * Throws {@link CredentialStoreError}, and nothing else, when it cannot tell.
   */
  authenticate: (
    token: string,
  ) => Promise<{ userId: string; tokenId: string; createProjects?: true } | null>;
  createProject?: (token: string, name: string) => Promise<string>;
  listProjects: (userId: string) => Promise<ConnectedProject[]>;
  withProject: ProjectRunner;
  compileService?: CompileService;
  readAsset?: HostedAssetReader;
  history?: HostedHistory;
  /**
   * Where Auto mode keeps its checkpoints and activity trail. Absent → the
   * connector never applies a change itself.
   */
  auto?: Pick<AutoApply, "checkpoints" | "activity" | "serialize">;
  maxConcurrent?: number;
  maxWaiting?: number;
  maxWaitMs?: number;
  checkReadiness?: () => Promise<boolean>;
  isDraining?: () => boolean;
  operations?: OperationalEndpoints;
}

/**
 * `limit` places, plus a short bounded queue: one agent sends calls in
 * parallel, and a brief burst should wait rather than fail.
 */
function createPlaces(limit: number, maxWaiting: number, maxWaitMs: number) {
  let taken = 0;
  const waiting = new Set<(granted: boolean) => void>();
  return {
    acquire(): Promise<boolean> {
      if (taken < limit) {
        taken++;
        return Promise.resolve(true);
      }
      if (waiting.size >= maxWaiting) return Promise.resolve(false);
      return new Promise((resolve) => {
        const settle = (granted: boolean) => {
          clearTimeout(timer);
          waiting.delete(settle);
          resolve(granted);
        };
        const timer = setTimeout(settle, maxWaitMs, false);
        waiting.add(settle);
      });
    },
    /** The place goes straight to the longest waiting call. */
    release(): void {
      const [next] = waiting;
      if (next) next(true);
      else taken--;
    },
  };
}

const BASE_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

const json = (
  status: number,
  body: unknown,
  extra: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...BASE_HEADERS, ...extra },
  });

/** The token a request presents: the path form wins, then the bearer header. */
function presentedToken(c: Context): string | null {
  const fromPath = c.req.param("token");
  if (fromPath !== undefined)
    return isConnectorToken(fromPath) ? fromPath : null;
  const header = c.req.header("authorization");
  const match = header === undefined ? null : /^Bearer ([^\s]+)$/.exec(header);
  return match !== null && isConnectorToken(match[1]) ? match[1]! : null;
}

export function createConnectorApp(deps: ConnectorAppDeps): Hono {
  const app = new Hono();
  const maxConcurrent = deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const places = createPlaces(
    maxConcurrent,
    deps.maxWaiting ?? DEFAULT_MAX_WAITING,
    deps.maxWaitMs ?? DEFAULT_MAX_WAIT_MS,
  );
  const metrics = createOperationMetrics();

  app.get("/healthz", (c) => c.text("ok"));
  app.get("/readyz", async (c) => {
    const ok = !deps.isDraining?.() && (deps.checkReadiness ? await deps.checkReadiness().catch(() => false) : true);
    return c.json({ ok }, ok ? 200 : 503);
  });
  const operationalRoutes = ["/metrics", "/internal/installation"];
  for (const path of operationalRoutes) app.get(path, async (c) =>
    (await operationalResponse(path, c.req.header("authorization"), { ...deps.operations, metrics: metrics.snapshot }))!);

  const handle = async (c: Context): Promise<Response> => {
    const refuse = (error: "draining" | "busy" | "unavailable") => {
      metrics.refuse();
      return json(503, { error }, { "retry-after": "2" });
    };
    if (deps.isDraining?.()) return refuse("draining");
    // POST only: with no session there is no server-to-client stream to open
    // (GET) and nothing to end (DELETE).
    if (c.req.method !== "POST")
      return json(405, { error: "method_not_allowed" }, { allow: "POST" });

    // One constant refusal for a missing, malformed, unknown, expired or
    // revoked token, and for a closed account.
    const token = presentedToken(c);
    let who: Awaited<ReturnType<ConnectorAppDeps["authenticate"]>>;
    try {
      who = token === null ? null : await deps.authenticate(token);
    } catch (error) {
      // A 401 would make clients drop a token that is still good.
      if (error instanceof CredentialStoreError) return refuse("unavailable");
      throw error;
    }
    if (who === null)
      return json(
        401,
        { error: "unauthorized" },
        { "www-authenticate": 'Bearer realm="galley-connector"' },
      );

    if (!(await places.acquire())) return refuse("busy");
    if (deps.isDraining?.()) {
      places.release();
      return refuse("draining");
    }
    const finish = metrics.begin();
    let succeeded = false;
    const server = new McpServer({ name: "galley", version: SERVER_VERSION });
    try {
      const stillAuthorized = async () => {
        if (token === null) return false;
        const current = await deps.authenticate(token).catch((error) => {
          if (error instanceof CredentialStoreError) return null;
          throw error;
        });
        return current?.userId === who.userId && current.tokenId === who.tokenId;
      };
      registerHostedTools(server, {
        stillAuthorized,
        ...(deps.history ? { history: deps.history } : {}),
        listProjects: () => deps.listProjects(who.userId),
        ...(who.createProjects && token && deps.auto && deps.createProject
          ? { createProject: deps.createProject.bind(null, token) } : {}),
        withProject: deps.withProject,
        ...(deps.readAsset ? { readAsset: deps.readAsset } : {}),
        ...(deps.compileService !== undefined
          ? { compileService: deps.compileService }
          : {}),
        ...(deps.auto !== undefined && token !== null
          ? {
              auto: {
                ...deps.auto,
                tokenId: who.tokenId,
                stillAuthorized,
              },
            }
          : {}),
      });
      const transport = new WebStandardStreamableHTTPServerTransport({
        // No sessionIdGenerator = stateless: no session id is issued or expected.
        // A plain JSON answer, complete when the handler returns.
        enableJsonResponse: true,
        maxRequestBodySize: MAX_REQUEST_BYTES,
      });
      await server.connect(transport);
      const res = await transport.handleRequest(c.req.raw);
      for (const [k, v] of Object.entries(BASE_HEADERS)) res.headers.set(k, v);
      succeeded = res.status < 500;
      return res;
    } finally {
      finish(succeeded);
      places.release();
      void server.close().catch(() => {});
    }
  };

  app.all("/mcp", handle);
  app.all("/mcp/:token", handle);
  app.notFound(() => json(404, { error: "not_found" }));
  // Never a stack, a message or the request line (the path may be a token).
  app.onError((error, c) => {
    const route = operationalRoutes.find((path) => path === c.req.path) ?? "/mcp";
    console.error(`galley connector: ${route} failed unexpectedly (${errorClass(error)})`);
    return json(500, { error: "internal" });
  });
  return app;
}
