import { expect, it } from "vitest";
import {
  InMemoryCapabilityRoomStore,
  InMemorySessionStore,
  InMemoryOidcLoginStateStore,
} from "@galley/auth/test-support";
import { createOriginBoundAuthRouter } from "./auth-router.js";
import { createWebServerApp } from "./index.js";
import { webDrainTimeoutMs } from "./server-config.js";

it("retains alternate-host OIDC, managed discovery, managed sharing and hosted runtime capabilities", async () => {
  const primary = new URL("https://accapo.example.com"),
    alternate = new URL("https://write.example.com");
  const sessions = new InMemorySessionStore();
  const { id } = await sessions.create({
    userId: "synthetic-user",
    createdAtMs: 1000,
    expiresAtMs: 100000,
  });
  const authRouter = createOriginBoundAuthRouter(
    {
      config: {
        issuer: "https://login.example.com",
        clientId: "accapo",
        authorizationEndpoint: "https://login.example.com/authorize",
        tokenEndpoint: "https://login.example.com/token",
        jwksUri: "https://login.example.com/jwks",
        redirectUri: primary.origin + "/auth/callback",
      },
      sessionStore: sessions,
      loginStateStore: new InMemoryOidcLoginStateStore(),
      now: () => 2000,
      jwks: async () => {
        throw Error("No callback token is exchanged in this offline test");
      },
      managedProvider: {
        baseUrl: "http://svincolo.internal",
        token: "synthetic-only",
      },
      capabilityRooms: {
        store: new InMemoryCapabilityRoomStore(),
        serverCopy: true,
        managedSharing: true,
      },
      fetch: async (url) =>
        new Response(
          JSON.stringify({
            data: String(url).includes("anthropic")
              ? []
              : [{ id: "terra", surfaces: { responses: "raw" } }],
            has_more: false,
            svincolo: { api_version: 1, partial: false },
          }),
          { headers: { "content-type": "application/json" } },
        ),
    },
    { primary, alternate },
  );
  const app = createWebServerApp({
    files: { read: async () => new TextEncoder().encode("<html></html>") },
    authRouter,
    publicAlias: { primary, alternate },
    compileUrl: primary.origin + "/compile",
    syncUrl: "wss://" + primary.host + "/sync",
    managedProvider: { label: "Svincolo" },
    hostedStorage: true,
    hostedConnector: true,
    serverCopy: true,
    managedSharing: true,
  });
  const cookie = `__Host-galley.sid=${id}`;
  for (const host of [primary, alternate]) {
    const login = await app.request(host.origin + "/auth/login");
    expect(
      new URL(login.headers.get("location")!).searchParams.get("redirect_uri"),
    ).toBe(host.origin + "/auth/callback");
    expect(
      (await app.request(host.origin + "/auth/me", { headers: { cookie } }))
        .status,
    ).toBe(200);
    const config = await (await app.request(host.origin + "/config.js")).text();
    const values = JSON.parse(
      config.replace(/^window\.__GALLEY_CONFIG__ = /, "").replace(/;\s*$/, ""),
    );
    expect(values).toMatchObject({
      compileUrl: host.origin + "/compile",
      syncUrl: "wss://" + host.host + "/sync",
      auth: true,
      managedProvider: { label: "Svincolo" },
      hostedStorage: true,
      hostedConnector: true,
      serverCopy: true,
      managedSharing: true,
    });
    const models = await app.request(host.origin + "/auth/managed-models", {
      headers: { cookie },
    });
    expect(models.status).toBe(200);
    expect(await models.json()).toMatchObject({ models: [{ id: "terra" }] });
    const body = JSON.stringify({
      roomId: "share-" + "1".repeat(32),
      kind: "share",
      projectId: "synthetic-project",
      humanShare: true,
    });
    const registered = await app.request(
      host.origin + "/auth/capability-rooms",
      {
        method: "POST",
        headers: {
          cookie,
          origin: host.origin,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        },
        body,
      },
    );
    expect(registered.status).toBe(200);
    expect(await registered.json()).toMatchObject({
      viewerRoomId: expect.stringMatching(/^view-/),
    });
  }
});

it("allows managed requests to drain through their image/catalog budget", () => {
  expect(webDrainTimeoutMs(true)).toBeGreaterThan(305_000 + 6_000);
  expect(webDrainTimeoutMs(false)).toBe(65_000);
});
