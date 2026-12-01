/**
 * Provider transport resolution + honest privacy copy (docs/providers.md,
 * docs/architecture.md "Model transport"). Pure, framework-agnostic logic the
 * model client and the settings UI both build on.
 *
 * The MVP's two transports:
 *   - direct: browser → provider. Auth header carries the client-side key.
 *   - proxy:  browser → @galley/proxy → provider. The client sends NO key; it
 *     selects a named upstream via `x-galley-upstream` and the proxy injects the
 *     key server-side. The call target is `${proxyUrl}/forward`.
 *
 * Invariants covered here: the key never appears in proxy-mode output, and
 * `redactedConfig` strips it for logging (keys are never logged — providers.md).
 */

import type { ProviderConfig } from "@galley/shared";
import { GALLEY_UPSTREAM_HEADER } from "@galley/shared";

export interface ResolvedTransport {
  /** Effective base URL the model client should call. */
  baseUrl: string;
  /** Extra request headers (auth in direct mode; upstream selector in proxy). */
  headers: Record<string, string>;
}

/**
 * Ollama transport is a free choice, like every other provider:
 *   - DIRECT → browser → Ollama on the user's OWN machine (`localhost:11434`).
 *   - PROXY  → browser → @galley/proxy → an Ollama on a server/cluster.
 * The proxy path is what makes a self-hosted (e.g. in-cluster) Ollama reachable
 * from a deployed HTTPS Galley with no CORS / mixed-content problems — the proxy
 * forwards to a keyless `UPSTREAM_OLLAMA_URL` server-side. The config is taken
 * as-is (no transport coercion), so both topologies work from one generic UI.
 */

/** Compute the call target + headers for a provider's configured transport. */
export function resolveTransport(config: ProviderConfig): ResolvedTransport {
  // Anthropic's Messages API rejects a request without its version header, so it
  // rides along in BOTH modes (the proxy forwards it upstream untouched).
  const headers: Record<string, string> =
    config.kind === "anthropic" ? { "anthropic-version": "2023-06-01" } : {};
  if (config.transport.mode === "proxy") {
    headers[GALLEY_UPSTREAM_HEADER] = config.transport.upstreamId;
    return {
      baseUrl: `${config.transport.proxyUrl.replace(/\/+$/, "")}/forward`,
      headers,
    };
  }
  // direct: attach the client-side key in the provider's auth scheme.
  const key = config.transport.apiKey;
  if (key) {
    if (config.kind === "anthropic") {
      headers["x-api-key"] = key;
    } else {
      headers["authorization"] = `Bearer ${key}`;
    }
  }
  return { baseUrl: config.baseUrl, headers };
}

export type DestinationScope = "loopback" | "lan" | "remote" | "unknown";

export interface EndpointDestination {
  /** Host and port only: never credentials, paths, query strings or fragments. */
  host: string | null;
  scope: DestinationScope;
}

/** Classify the configured first hop without DNS requests or ownership guesses. */
export function endpointDestination(
  value: string,
  protocols: readonly string[] = ["http:", "https:"],
): EndpointDestination {
  try {
    const url = new URL(value);
    if (!protocols.includes(url.protocol) || !url.hostname)
      return { host: null, scope: "unknown" };
    const hostname = url.hostname.toLowerCase();
    const ip = hostname.split(".").map(Number);
    const ipv4 =
      ip.length === 4 &&
      ip.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
    const loopback =
      hostname === "localhost" ||
      hostname === "[::1]" ||
      (ipv4 && ip[0] === 127);
    const lan =
      (ipv4 &&
        (ip[0] === 10 ||
          (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) ||
          (ip[0] === 192 && ip[1] === 168) ||
          (ip[0] === 169 && ip[1] === 254))) ||
      /^\[(?:f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(hostname);
    return {
      host: url.host,
      scope: loopback ? "loopback" : lan ? "lan" : "remote",
    };
  } catch {
    return { host: null, scope: "unknown" };
  }
}

export interface ProviderDestination extends EndpointDestination {
  mode: "direct" | "proxy";
}

/** The browser's actual call target. `isLocal` and the provider label are not evidence. */
export function providerDestination(
  config: ProviderConfig,
): ProviderDestination {
  return {
    ...endpointDestination(
      config.transport.mode === "proxy"
        ? config.transport.proxyUrl
        : config.baseUrl,
    ),
    mode: config.transport.mode,
  };
}

export type PrivacyPosture =
  | "local"
  | "lan-direct"
  | "unknown-direct"
  | "cloud-direct"
  | "cloud-via-proxy";

/** Compatibility posture names; proxy upstream locality cannot be inferred client-side. */
export function privacyPosture(config: ProviderConfig): PrivacyPosture {
  const destination = providerDestination(config);
  if (destination.mode === "proxy") return "cloud-via-proxy";
  if (destination.scope === "loopback") return "local";
  if (destination.scope === "lan") return "lan-direct";
  if (destination.scope === "unknown") return "unknown-direct";
  return "cloud-direct";
}

/** Honest first-hop disclosure; even a loopback service may forward data elsewhere. */
export function privacyStatement(config: ProviderConfig): string {
  const { host, scope, mode } = providerDestination(config);
  if (mode === "proxy") {
    return host
      ? `Document context is sent to proxy ${host}, then to its configured model upstream. The proxy determines the final destination; verify its operator and configuration.`
      : "Document context will be sent through a proxy, but its destination could not be identified. Check the proxy URL before sending.";
  }
  if (!host)
    return "The document destination could not be identified. Check the endpoint URL before sending.";
  const destination =
    scope === "loopback"
      ? "device-local endpoint"
      : scope === "lan"
        ? "LAN endpoint"
        : "remote endpoint";
  return (
    `Document context is sent directly to ${destination} ${host}. ` +
    (scope === "loopback"
      ? "That service may forward data elsewhere; check its configuration."
      : "It leaves this device. Check the service’s data policy.")
  );
}

/** A copy of the config safe to log: the API key is redacted (never logged). */
export function redactedConfig(config: ProviderConfig): ProviderConfig {
  if (config.transport.mode === "direct" && config.transport.apiKey) {
    return {
      ...config,
      transport: { ...config.transport, apiKey: "[redacted]" },
    };
  }
  return config;
}
