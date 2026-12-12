import type { HostedConfig } from "./config.js";

/** Prefixes identify services even when the relay and compiler share an ingress. */
export async function hostedDependenciesReady(
  config: Pick<HostedConfig, "syncUrl" | "compileUrl">,
  request: typeof fetch = fetch,
): Promise<boolean> {
  const relay = new URL(config.syncUrl);
  relay.protocol = relay.protocol === "wss:" ? "https:" : "http:";
  const endpoints = [relay];
  if (config.compileUrl) endpoints.push(new URL(config.compileUrl));
  return (
    await Promise.all(
      endpoints.map(async (url) => {
        url.pathname = url.pathname.replace(/\/+$/, "") + "/readyz";
        try {
          const response = await request(url, {
            signal: AbortSignal.timeout(800),
            redirect: "error",
          });
          await response.body?.cancel();
          return response.ok;
        } catch {
          return false;
        }
      }),
    )
  ).every(Boolean);
}
