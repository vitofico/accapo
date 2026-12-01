import { describe, it, expect } from "vitest";
import { GALLEY_UPSTREAM_HEADER } from "@galley/shared";
import type { ProviderConfig } from "@galley/shared";
import {
  endpointDestination,
  providerDestination,
  privacyPosture,
  privacyStatement,
  redactedConfig,
  resolveTransport,
} from "./provider-transport.js";

const openaiDirect: ProviderConfig = {
  kind: "openai-compatible",
  label: "OpenAI",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  isLocal: false,
  transport: { mode: "direct", apiKey: "sk-secret" },
};

const anthropicDirect: ProviderConfig = {
  kind: "anthropic",
  label: "Claude",
  baseUrl: "https://api.anthropic.com/v1",
  model: "claude-sonnet-4-6",
  isLocal: false,
  transport: { mode: "direct", apiKey: "sk-ant-secret" },
};

const ollamaLocal: ProviderConfig = {
  kind: "ollama",
  label: "Ollama",
  baseUrl: "http://localhost:11434/v1",
  model: "llama3",
  isLocal: true,
  transport: { mode: "direct" },
};

const openaiProxy: ProviderConfig = {
  kind: "openai-compatible",
  label: "OpenAI via proxy",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  isLocal: false,
  transport: {
    mode: "proxy",
    proxyUrl: "http://localhost:8787/",
    upstreamId: "openai",
  },
};

describe("resolveTransport — direct", () => {
  it("uses a Bearer token for openai-compatible", () => {
    expect(resolveTransport(openaiDirect)).toEqual({
      baseUrl: "https://api.openai.com/v1",
      headers: { authorization: "Bearer sk-secret" },
    });
  });

  it("uses x-api-key + version for anthropic", () => {
    const r = resolveTransport(anthropicDirect);
    expect(r.headers["x-api-key"]).toBe("sk-ant-secret");
    expect(r.headers["anthropic-version"]).toBe("2023-06-01");
    expect(r.headers.authorization).toBeUndefined();
  });

  it("sends no auth header for a keyless local endpoint", () => {
    expect(resolveTransport(ollamaLocal)).toEqual({
      baseUrl: "http://localhost:11434/v1",
      headers: {},
    });
  });
});

describe("resolveTransport — proxy", () => {
  it("targets /forward with the upstream selector and NO key", () => {
    const r = resolveTransport(openaiProxy);
    expect(r.baseUrl).toBe("http://localhost:8787/forward");
    expect(r.headers[GALLEY_UPSTREAM_HEADER]).toBe("openai");
    // The key must never leave for the browser→proxy hop.
    expect(JSON.stringify(r)).not.toContain("sk-");
    expect(r.headers.authorization).toBeUndefined();
  });
});

describe("anthropic via proxy — native Messages API through @galley/proxy", () => {
  const anthropicProxy: ProviderConfig = {
    kind: "anthropic",
    label: "Claude via proxy",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-haiku-4-5",
    isLocal: false,
    transport: {
      mode: "proxy",
      proxyUrl: "http://localhost:8787",
      upstreamId: "anthropic",
    },
  };

  it("still carries anthropic-version (Anthropic rejects requests without it)", () => {
    expect(resolveTransport(anthropicProxy)).toEqual({
      baseUrl: "http://localhost:8787/forward",
      headers: {
        "anthropic-version": "2023-06-01",
        [GALLEY_UPSTREAM_HEADER]: "anthropic",
      },
    });
  });
});

describe("ollama via proxy — a self-hosted (server/cluster) Ollama", () => {
  // A deployed Galley reaches an in-cluster Ollama THROUGH @galley/proxy: the
  // browser can't call the cluster's internal/keyless endpoint directly (CORS +
  // mixed-content), so it selects a named upstream and the proxy forwards. This
  // is a supported topology — the transport layer must NOT coerce it to direct.
  const ollamaProxy: ProviderConfig = {
    kind: "ollama",
    label: "Ollama (cluster)",
    baseUrl: "http://localhost:11434/v1",
    model: "gpt-oss:120b-cloud",
    isLocal: true,
    transport: {
      mode: "proxy",
      proxyUrl: "https://galley.example/llm-token",
      upstreamId: "ollama",
    },
  };

  it("resolveTransport targets /forward with the upstream selector, no key", () => {
    const r = resolveTransport(ollamaProxy);
    expect(r.baseUrl).toBe("https://galley.example/llm-token/forward");
    expect(r.headers[GALLEY_UPSTREAM_HEADER]).toBe("ollama");
    expect(r.headers.authorization).toBeUndefined();
  });

  it("reports the proxy without guessing upstream locality or ownership", () => {
    expect(privacyPosture(ollamaProxy)).toBe("cloud-via-proxy");
    // …but the doc DOES leave the browser to the proxy, so don't claim otherwise.
    const copy = privacyStatement(ollamaProxy);
    expect(copy).not.toMatch(/stays on your machine/i);
    expect(copy).toContain("galley.example");
    expect(copy).not.toContain("llm-token");
    expect(copy).not.toMatch(/infrastructure you control|never a third.party/i);
  });
});

describe("privacy posture & copy", () => {
  it("classifies the three postures", () => {
    expect(privacyPosture(ollamaLocal)).toBe("local");
    expect(privacyPosture(openaiDirect)).toBe("cloud-direct");
    expect(privacyPosture(openaiProxy)).toBe("cloud-via-proxy");
  });

  it("writes honest statements that reflect each posture", () => {
    expect(privacyStatement(ollamaLocal)).toContain(
      "device-local endpoint localhost:11434",
    );
    expect(privacyStatement(ollamaLocal)).toContain(
      "may forward data elsewhere",
    );
    expect(privacyStatement(openaiDirect)).toContain("api.openai.com");
    expect(privacyStatement(openaiProxy)).toContain("localhost:8787");
    expect(privacyStatement(openaiProxy)).toMatch(/configured model upstream/i);
  });
});

describe("redactedConfig", () => {
  it("strips the API key for logging", () => {
    const safe = redactedConfig(openaiDirect);
    expect(JSON.stringify(safe)).not.toContain("sk-secret");
    expect(safe.transport).toMatchObject({
      mode: "direct",
      apiKey: "[redacted]",
    });
  });

  it("leaves proxy/local configs unchanged (no client key to redact)", () => {
    expect(redactedConfig(openaiProxy)).toEqual(openaiProxy);
    expect(redactedConfig(ollamaLocal)).toEqual(ollamaLocal);
  });
});

describe("actual destination classification", () => {
  it.each([
    "http://localhost:11434/v1",
    "http://127.0.0.1/v1",
    "http://127.2.3.4",
    "http://[::1]:11434",
  ])("identifies loopback first hop: %s", (url) => {
    expect(endpointDestination(url).scope).toBe("loopback");
  });
  it.each([
    "http://10.0.0.1",
    "http://172.16.1.2",
    "http://172.31.1.2",
    "http://192.168.1.2",
    "http://169.254.1.2",
    "http://[fd00::1]",
    "http://[fe80::1]",
  ])("identifies LAN first hop: %s", (url) => {
    expect(endpointDestination(url).scope).toBe("lan");
  });
  it.each([
    "https://models.example",
    "http://172.15.1.2",
    "http://172.32.1.2",
    "http://localhost.example",
    "http://workstation",
    "http://[2001:db8::1]",
  ])(
    "does not infer device locality from DNS or unrelated addresses: %s",
    (url) => {
      expect(endpointDestination(url).scope).toBe("remote");
    },
  );
  it.each([
    "not a url",
    "",
    "/relative",
    "file:///etc/model",
    "data:text/plain,model",
  ])("fails conservatively for unidentified destinations: %s", (url) => {
    expect(endpointDestination(url)).toEqual({ host: null, scope: "unknown" });
    expect(privacyStatement({ ...ollamaLocal, baseUrl: url })).toContain(
      "could not be identified",
    );
  });
  it("uses the actual endpoint even when Ollama or isLocal suggests locality", () => {
    const remote = { ...ollamaLocal, baseUrl: "https://models.example/v1" };
    expect(privacyPosture(remote)).toBe("cloud-direct");
    expect(privacyStatement(remote)).toContain(
      "remote endpoint models.example",
    );
    expect(privacyStatement(remote)).toContain("leaves this device");
    const lan = { ...remote, baseUrl: "http://192.168.1.8:11434/v1" };
    expect(privacyPosture(lan)).toBe("lan-direct");
    expect(privacyStatement(lan)).toContain("LAN endpoint 192.168.1.8:11434");
    expect(
      privacyPosture({ ...openaiDirect, baseUrl: "http://localhost/v1" }),
    ).toBe("local");
  });
  it("shows only the host, regardless of sensitive URL components", () => {
    const config = {
      ...openaiDirect,
      baseUrl:
        "https://user:password@api.example:8443/private-path?token=secret#fragment",
    };
    expect(providerDestination(config)).toEqual({
      host: "api.example:8443",
      scope: "remote",
      mode: "direct",
    });
    const copy = privacyStatement(config);
    expect(copy).toContain("api.example:8443");
    expect(copy).not.toMatch(
      /user|password|private-path|secret|fragment|sk-secret/,
    );
  });
  it("uses proxyUrl instead of the informational upstream URL, for local or remote proxies", () => {
    for (const proxyUrl of [
      "https://user:password@proxy.example/private?key=secret",
      "http://localhost:8787/private",
    ]) {
      const config: ProviderConfig = {
        ...ollamaLocal,
        transport: { mode: "proxy", proxyUrl, upstreamId: "private-id" },
      };
      expect(providerDestination(config).mode).toBe("proxy");
      const copy = privacyStatement(config);
      expect(copy).toContain("configured model upstream");
      expect(copy).not.toMatch(
        /11434|password|private|secret|device-local|infrastructure you control/,
      );
    }
  });
});
