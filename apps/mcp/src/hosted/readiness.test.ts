import { expect, it } from "vitest";
import { hostedDependenciesReady } from "./readiness.js";

it.each(["", "/", "//"])(
  "preserves service prefixes before readiness, suffix %s",
  async (suffix) => {
    const calls: string[] = [];
    const config = {
      syncUrl: "wss://app/sync" + suffix,
      compileUrl: "https://app/typeset" + suffix,
    };
    expect(
      await hostedDependenciesReady(config, async (url, opts) => {
        calls.push(String(url));
        expect(opts?.redirect).toBe("error");
        expect(opts?.signal).toBeTruthy();
        return new Response(null, {
          status: new URL(String(url)).pathname === "/readyz" ? 404 : 200,
        });
      }),
    ).toBe(true);
    expect(calls).toEqual([
      "https://app/sync/readyz",
      "https://app/typeset/readyz",
    ]);
    expect(
      await hostedDependenciesReady(
        config,
        async (url) =>
          new Response(null, {
            status: String(url).includes("typeset") ? 503 : 200,
          }),
      ),
    ).toBe(false);
    expect(
      await hostedDependenciesReady(
        { syncUrl: "ws://relay" },
        async (url) =>
          new Response(null, {
            status: String(url) === "http://relay/readyz" ? 200 : 404,
          }),
      ),
    ).toBe(true);
  },
);
