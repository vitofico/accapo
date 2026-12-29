/**
 * 14-E auth activation — the pure boot-gate logic, exercised with an injected
 * fetch (no React, no browser; mirrors the provider-storage.ts seam style).
 *
 * The CRITICAL contract pinned here: the gate NEVER probes for auth — when the
 * server is auth-off, /auth/me falls through to the SPA wildcard and answers
 * index.html 200, so probing would mis-detect. `isAuthEnabled` trusts ONLY the
 * server-rendered `window.__GALLEY_CONFIG__.auth === true` flag.
 */
import { describe, it, expect } from "vitest";
import {
  isAuthEnabled,
  fetchAuthState,
  signInUrl,
  signOut,
  verifySignedOut,
  type AuthFetch,
} from "./auth-gate.js";

function jsonResponse(status: number, body: unknown): ReturnType<AuthFetch> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

describe("isAuthEnabled (the server-rendered flag, never a probe)", () => {
  it("is true ONLY for a literal `auth: true`", () => {
    expect(isAuthEnabled({ auth: true })).toBe(true);
    expect(isAuthEnabled({ compileUrl: "http://x", auth: true })).toBe(true);
  });

  it("is false for everything else (absent global, absent key, wrong type)", () => {
    expect(isAuthEnabled(undefined)).toBe(false);
    expect(isAuthEnabled(null)).toBe(false);
    expect(isAuthEnabled({})).toBe(false);
    expect(isAuthEnabled({ compileUrl: "http://x" })).toBe(false);
    expect(isAuthEnabled({ auth: false })).toBe(false);
    expect(isAuthEnabled({ auth: "true" })).toBe(false);
    expect(isAuthEnabled({ auth: 1 })).toBe(false);
    expect(isAuthEnabled("auth")).toBe(false);
  });
});

describe("fetchAuthState (injected fetch)", () => {
  it("authenticated: 200 with a userId → the user, display preferred over userId", async () => {
    const fetchImpl: AuthFetch = (input, init) => {
      expect(input).toBe("/auth/me");
      expect(init?.credentials).toBe("same-origin");
      // The boot authority must NEVER be answered from a cache — a stale
      // `authenticated: true` would render the app after logout/expiry.
      expect(init?.cache).toBe("no-store");
      return jsonResponse(200, {
        authenticated: true,
        userId: "oidc:abc",
        display: "Ada Lovelace",
      });
    };
    expect(await fetchAuthState(fetchImpl)).toEqual({
      kind: "authenticated",
      user: { userId: "oidc:abc", display: "Ada Lovelace" },
    });
  });

  it("authenticated without a display claim → falls back to the userId", async () => {
    const state = await fetchAuthState(() =>
      jsonResponse(200, { authenticated: true, userId: "oidc:abc" }),
    );
    expect(state).toEqual({
      kind: "authenticated",
      user: { userId: "oidc:abc", display: "oidc:abc" },
    });
  });

  it("401 → unauthenticated", async () => {
    expect(
      await fetchAuthState(() => jsonResponse(401, { authenticated: false })),
    ).toEqual({
      kind: "unauthenticated",
    });
  });

  it("fails CLOSED to unauthenticated: network error, malformed JSON, wrong shape", async () => {
    expect(
      await fetchAuthState(() => Promise.reject(new Error("offline"))),
    ).toEqual({
      kind: "unauthenticated",
    });
    expect(
      await fetchAuthState(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.reject(new Error("not json")),
        }),
      ),
    ).toEqual({ kind: "unauthenticated" });
    // A 200 that is NOT a real /auth/me payload (e.g. some other JSON) → signed out.
    expect(
      await fetchAuthState(() => jsonResponse(200, { hello: "world" })),
    ).toEqual({
      kind: "unauthenticated",
    });
    expect(
      await fetchAuthState(() => jsonResponse(200, { authenticated: true })),
    ).toEqual({
      kind: "unauthenticated", // no userId → not a valid session
    });
  });
});

describe("signInUrl (returnTo = the current same-origin path)", () => {
  it("encodes path + search into returnTo", () => {
    expect(signInUrl("/p/proj-1", "?a=1&b=2")).toBe(
      `/auth/login?returnTo=${encodeURIComponent("/p/proj-1?a=1&b=2")}`,
    );
    expect(signInUrl("/", "")).toBe(
      `/auth/login?returnTo=${encodeURIComponent("/")}`,
    );
  });

  it("keeps a settings section and drops every other fragment", () => {
    expect(signInUrl("/settings", "?from=%2Fp%2Fa", "#ai")).toBe(
      `/auth/login?returnTo=${encodeURIComponent("/settings?from=%2Fp%2Fa#ai")}`,
    );
    expect(signInUrl("/p/a", "", "#a-quoted-passage")).toBe(signInUrl("/p/a", ""));
    expect(signInUrl("//evil.example", "", "#ai")).toBe(signInUrl("/", ""));
  });

  it("defensively collapses non-path inputs to / (the server re-validates anyway)", () => {
    expect(signInUrl("", "")).toBe(
      `/auth/login?returnTo=${encodeURIComponent("/")}`,
    );
    expect(signInUrl("//evil.example", "")).toBe(
      `/auth/login?returnTo=${encodeURIComponent("/")}`,
    );
  });
});

describe("signOut", () => {
  it("confirms logout using a fresh uncached session check", async () => {
    const calls: string[] = [];
    const result = await signOut((input, init) => {
      calls.push(input);
      if (input === "/auth/me") expect(init?.cache).toBe("no-store");
      return jsonResponse(input === "/auth/logout" ? 204 : 401, null);
    });
    expect(calls).toEqual(["/auth/logout", "/auth/me"]);
    expect(result).toEqual({ kind: "confirmed" });
  });
  it("reports offline failure without claiming session absence", async () => {
    expect(
      (await signOut(() => Promise.reject(new Error("offline")))).kind,
    ).toBe("failed");
  });
  it("does not claim success if logout is refused or the session remains active", async () => {
    expect((await signOut(() => jsonResponse(503, null))).kind).toBe("failed");
    expect(
      (
        await signOut((input) =>
          jsonResponse(
            200,
            input === "/auth/me" ? { authenticated: true } : {},
          ),
        )
      ).kind,
    ).toBe("failed");
  });
  it("can verify session absence after connectivity returns", async () => {
    expect((await verifySignedOut(() => jsonResponse(401, null))).kind).toBe(
      "confirmed",
    );
  });
});
