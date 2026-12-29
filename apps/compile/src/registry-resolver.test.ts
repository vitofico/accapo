/**
 * Roadmap #3 slice 5b: registry fetch + prewarm. Offline — a fake `fetch` serves a
 * real gzipped ustar built in memory, with the integrity manifest computed from
 * those exact bytes. Asserts the happy path AND the ADR-0016 fail-closed
 * behaviors: missing/mismatched integrity, redirect, non-200, compressed cap,
 * unsafe base URL, and per-package omission in prewarm.
 */
import { describe, it, expect, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import type { PackageSpec } from "@galley/compiler";
import {
  RegistryError,
  fetchPackageFiles,
  fetchRegistryArtifact,
  prewarmRegistry,
  type IntegrityManifest,
} from "./registry-resolver.js";

const BLOCK = 512;
const enc = new TextEncoder();

/** Minimal strict-ustar writer (regular files only) → bytes. */
function makeTar(files: Array<{ path: string; text: string }>): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const f of files) {
    const data = enc.encode(f.text);
    const h = new Uint8Array(BLOCK);
    const put = (s: string, at: number, len: number) => {
      for (let i = 0; i < Math.min(s.length, len); i++)
        h[at + i] = s.charCodeAt(i);
    };
    const octal = (v: number, at: number, len: number) => {
      put(v.toString(8).padStart(len - 1, "0"), at, len - 1);
      h[at + len - 1] = 0;
    };
    put(f.path, 0, 100);
    octal(0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(data.length, 124, 12);
    octal(0, 136, 12);
    h[156] = 0x30; // regular
    put("ustar\0", 257, 6);
    put("00", 263, 2);
    for (let i = 148; i < 156; i++) h[i] = 0x20;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += h[i]!;
    put(sum.toString(8).padStart(6, "0"), 148, 6);
    h[154] = 0;
    h[155] = 0x20;
    const padded = Math.ceil(data.length / BLOCK) * BLOCK;
    const blk = new Uint8Array(BLOCK + padded);
    blk.set(h, 0);
    blk.set(data, BLOCK);
    blocks.push(blk);
  }
  const end = new Uint8Array(BLOCK * 2);
  const len = blocks.reduce((n, b) => n + b.length, 0) + end.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const b of blocks) {
    out.set(b, off);
    off += b.length;
  }
  out.set(end, off);
  return out;
}

const PROBE_SPEC: PackageSpec = {
  namespace: "preview",
  name: "probe",
  version: "0.1.0",
};
const PROBE_FILES = [
  {
    path: "typst.toml",
    text: `[package]\nname = "probe"\nversion = "0.1.0"\nentrypoint = "lib.typ"\n`,
  },
  { path: "lib.typ", text: `#let hi() = [hi]\n` },
];
const PROBE_GZ = new Uint8Array(gzipSync(makeTar(PROBE_FILES)));
const PROBE_INTEGRITY: IntegrityManifest = {
  "@preview/probe:0.1.0": {
    sha256: createHash("sha256").update(PROBE_GZ).digest("hex"),
    size: PROBE_GZ.length,
  },
};

const BASE = "http://127.0.0.1:9/registry"; // loopback fixture base

function fetchReturning(bytes: Uint8Array, status = 200): typeof fetch {
  return (async () =>
    new Response(status === 200 ? bytes : null, {
      status,
    })) as unknown as typeof fetch;
}

describe("fetchPackageFiles", () => {
  it("fetches, verifies integrity, and strictly extracts a package", async () => {
    const files = await fetchPackageFiles(PROBE_SPEC, {
      baseUrl: BASE,
      integrity: PROBE_INTEGRITY,
      fetch: fetchReturning(PROBE_GZ),
    });
    expect(files.map((f) => f.path)).toEqual(["typst.toml", "lib.typ"]);
  });

  it("builds the URL only from the validated spec + fixed base", async () => {
    const calls: string[] = [];
    const spyFetch = (async (url: string) => {
      calls.push(url);
      return new Response(PROBE_GZ, { status: 200 });
    }) as unknown as typeof fetch;
    await fetchPackageFiles(PROBE_SPEC, {
      baseUrl: BASE,
      integrity: PROBE_INTEGRITY,
      fetch: spyFetch,
    });
    expect(calls[0]).toBe(
      "http://127.0.0.1:9/registry/preview/probe-0.1.0.tar.gz",
    );
  });

  it("fails closed when no integrity entry exists", async () => {
    await expect(
      fetchPackageFiles(PROBE_SPEC, {
        baseUrl: BASE,
        integrity: {},
        fetch: fetchReturning(PROBE_GZ),
      }),
    ).rejects.toBeInstanceOf(RegistryError);
  });

  it("fails closed on an integrity hash mismatch", async () => {
    const wrong: IntegrityManifest = {
      "@preview/probe:0.1.0": {
        sha256: "00".repeat(32),
        size: PROBE_GZ.length,
      },
    };
    await expect(
      fetchPackageFiles(PROBE_SPEC, {
        baseUrl: BASE,
        integrity: wrong,
        fetch: fetchReturning(PROBE_GZ),
      }),
    ).rejects.toThrow();
  });

  it("rejects a redirect (manual, no following)", async () => {
    await expect(
      fetchPackageFiles(PROBE_SPEC, {
        baseUrl: BASE,
        integrity: PROBE_INTEGRITY,
        fetch: fetchReturning(PROBE_GZ, 302),
      }),
    ).rejects.toBeInstanceOf(RegistryError);
  });

  it("rejects a non-200 response", async () => {
    await expect(
      fetchPackageFiles(PROBE_SPEC, {
        baseUrl: BASE,
        integrity: PROBE_INTEGRITY,
        fetch: fetchReturning(PROBE_GZ, 404),
      }),
    ).rejects.toBeInstanceOf(RegistryError);
  });

  it("rejects a compressed body over the cap", async () => {
    await expect(
      fetchPackageFiles(PROBE_SPEC, {
        baseUrl: BASE,
        integrity: PROBE_INTEGRITY,
        fetch: fetchReturning(PROBE_GZ),
        maxCompressedBytes: 4,
      }),
    ).rejects.toThrow(/too large/);
  });

  it("rejects a non-preview namespace", async () => {
    await expect(
      fetchPackageFiles(
        { namespace: "local", name: "x", version: "0.1.0" },
        {
          baseUrl: BASE,
          integrity: PROBE_INTEGRITY,
          fetch: fetchReturning(PROBE_GZ),
        },
      ),
    ).rejects.toThrow(/preview/);
  });

  it("rejects an unsafe (non-https, non-loopback) base URL", async () => {
    await expect(
      fetchPackageFiles(PROBE_SPEC, {
        baseUrl: "http://evil.example.com",
        integrity: PROBE_INTEGRITY,
        fetch: fetchReturning(PROBE_GZ),
      }),
    ).rejects.toThrow(/https/);
  });

  it("rejects a base URL with credentials", async () => {
    await expect(
      fetchPackageFiles(PROBE_SPEC, {
        baseUrl: "https://user:pass@packages.example.com",
        integrity: PROBE_INTEGRITY,
        fetch: fetchReturning(PROBE_GZ),
      }),
    ).rejects.toThrow(/credentials/);
  });

  it("rejects a cloud-metadata / link-local base URL even over https, without fetching (#22.2 SSRF)", async () => {
    for (const baseUrl of [
      "https://169.254.169.254/",
      "https://[fe80::1]/registry",
      "https://metadata.google.internal/",
    ]) {
      let called = false;
      const spyFetch = (async () => {
        called = true;
        return new Response(PROBE_GZ, { status: 200 });
      }) as unknown as typeof fetch;
      await expect(
        fetchPackageFiles(PROBE_SPEC, {
          baseUrl,
          integrity: PROBE_INTEGRITY,
          fetch: spyFetch,
        }),
      ).rejects.toBeInstanceOf(RegistryError);
      expect(called).toBe(false); // refused before any network call
    }
  });
});

describe("fetchRegistryArtifact (shared network edge)", () => {
  it("rejects a spec that does not round-trip the strict parser, without fetching", async () => {
    let called = false;
    const spyFetch = (async () => {
      called = true;
      return new Response(PROBE_GZ, { status: 200 });
    }) as unknown as typeof fetch;
    // A hand-built PackageSpec with an illegal name (bypasses parsePackageSpec).
    await expect(
      fetchRegistryArtifact(
        { namespace: "preview", name: "../evil", version: "1.0.0" },
        { baseUrl: BASE, fetch: spyFetch },
      ),
    ).rejects.toThrow(/invalid package spec/);
    expect(called).toBe(false);
  });

  it("rejects a body whose declared Content-Length exceeds the cap", async () => {
    const oversized = (async () =>
      new Response(PROBE_GZ, {
        status: 200,
        headers: { "content-length": String(PROBE_GZ.length) },
      })) as unknown as typeof fetch;
    await expect(
      fetchRegistryArtifact(PROBE_SPEC, {
        baseUrl: BASE,
        fetch: oversized,
        maxCompressedBytes: 4,
      }),
    ).rejects.toThrow(/too large/);
  });
});

describe("prewarmRegistry", () => {
  it("builds a synchronous resolver from fetched packages", async () => {
    const resolver = await prewarmRegistry([PROBE_SPEC], {
      baseUrl: BASE,
      integrity: PROBE_INTEGRITY,
      fetch: fetchReturning(PROBE_GZ),
    });
    const resolved = resolver.resolve(PROBE_SPEC);
    expect(resolved!.map((f) => f.path)).toContain(
      "/packages/preview/probe/0.1.0/typst.toml",
    );
  });

  it("omits a package that fails (resolver returns null → compile fails closed)", async () => {
    // No integrity entry → fetch throws → package omitted.
    const resolver = await prewarmRegistry([PROBE_SPEC], {
      baseUrl: BASE,
      integrity: {},
      fetch: fetchReturning(PROBE_GZ),
    });
    expect(resolver.resolve(PROBE_SPEC)).toBeNull();
  });

  it("deduplicates specs", async () => {
    let calls = 0;
    const counting = (async () => {
      calls++;
      return new Response(PROBE_GZ, { status: 200 });
    }) as unknown as typeof fetch;
    await prewarmRegistry([PROBE_SPEC, { ...PROBE_SPEC }], {
      baseUrl: BASE,
      integrity: PROBE_INTEGRITY,
      fetch: counting,
    });
    expect(calls).toBe(1);
  });
});

it("prewarms pinned transitive imports once and never fetches an unpinned dependency", async () => {
  const root = new Uint8Array(
    gzipSync(
      makeTar([
        {
          path: "typst.toml",
          text: '[package]\nname="root"\nversion="1.0.0"\nentrypoint="lib.typ"',
        },
        {
          path: "lib.typ",
          text: '#import "@preview/probe:0.1.0": hi\n#import "@preview/absent:1.0.0": *',
        },
      ]),
    ),
  );
  const requests: string[] = [];
  const resolver = await prewarmRegistry(
    [{ namespace: "preview", name: "root", version: "1.0.0" }],
    {
      baseUrl: "https://packages.typst.org",
      integrity: {
        ...PROBE_INTEGRITY,
        "@preview/root:1.0.0": {
          sha256: createHash("sha256").update(root).digest("hex"),
          size: root.length,
        },
      },
      fetch: (async (url) => {
        requests.push(String(url));
        return new Response(String(url).includes("root-") ? root : PROBE_GZ);
      }) as typeof fetch,
    },
  );
  expect(requests).toHaveLength(2);
  expect(resolver.resolve(PROBE_SPEC)).not.toBeNull();
  expect(requests.some((x) => x.includes("absent"))).toBe(false);
});

describe("verified package cache", () => {
  it("coalesces repeated graph loads but never reuses a changed integrity entry", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return new Response(PROBE_GZ);
    }) as typeof fetch;
    const options = {
      baseUrl: BASE,
      integrity: PROBE_INTEGRITY,
      fetch: fetcher,
    };
    const results = await Promise.all(
      Array.from({ length: 100 }, () => prewarmRegistry([PROBE_SPEC], options)),
    );
    expect(calls).toBe(1);
    expect(results.every((r) => r.resolve(PROBE_SPEC) !== null)).toBe(true);
    const wrong = {
      ...options,
      integrity: {
        "@preview/probe:0.1.0": {
          sha256: "00".repeat(32),
          size: PROBE_GZ.length,
        },
      },
    };
    expect(
      (await prewarmRegistry([PROBE_SPEC], wrong)).resolve(PROBE_SPEC),
    ).toBeNull();
    expect(calls).toBe(2);
  });
});

it("production per-job workers reuse the parent-owned verified package across isolated compiles", async () => {
  const repetitions = Math.max(
    3,
    Math.min(100, Number(process.env.PACKAGE_CACHE_COMPILES) || 3),
  );
  const { createIsolatedBackend, realWorkerFactory } =
    await import("./isolated-backend.js");
  let fetches = 0;
  const network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    fetches++;
    return new Response(PROBE_GZ);
  });
  const factory = realWorkerFactory(undefined, {
    baseUrl: BASE,
    integrity: PROBE_INTEGRITY,
  });
  let live = 0;
  let peak = 0;
  const backend = createIsolatedBackend({
    timeoutMs: 10_000,
    createWorker: () => {
      const worker = factory();
      live++;
      peak = Math.max(peak, live);
      return {
        ...worker,
        terminate: async () => {
          try {
            return await worker.terminate();
          } finally {
            live--;
          }
        },
      };
    },
  });
  try {
    for (let i = 0; i < repetitions; i++) {
      const result = await backend.check(
        '#import "@preview/probe:0.1.0": hi\n#hi()',
      );
      expect(result.ok).toBe(true);
    }
    expect(fetches).toBe(1);
    expect(peak).toBe(1);
    expect(live).toBe(0);
    if (repetitions === 100)
      console.log(
        JSON.stringify({
          parentCacheCompiles: repetitions,
          fetches,
          peakWorkers: peak,
          remainingWorkers: live,
        }),
      );
    const changed = createIsolatedBackend({
      createWorker: realWorkerFactory(undefined, {
        baseUrl: BASE,
        integrity: {
          "@preview/probe:0.1.0": {
            sha256: "00".repeat(32),
            size: PROBE_GZ.length,
          },
        },
      }),
    });
    expect(
      (await changed.check('#import "@preview/probe:0.1.0": hi\n#hi()')).ok,
    ).toBe(false);
    expect(fetches).toBe(2);
  } finally {
    network.mockRestore();
  }
}, 180_000);

it("the validated cache refuses excess distinct misses instead of queueing without bound", async () => {
  const { ValidatedPackageCache } = await import("./registry-resolver.js");
  const cache = new ValidatedPackageCache(1024, 1);
  let release!: (files: import("@galley/compiler").PackageFile[]) => void;
  const first = cache.load(
    "one",
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await expect(cache.load("two", async () => [])).rejects.toThrow(/busy/);
  release([]);
  await first;
});

it("bounds LRU entry count as well as payload bytes and returns independent copies", async () => {
  const { ValidatedPackageCache } = await import("./registry-resolver.js");
  const cache = new ValidatedPackageCache(1024, 1, 1);
  let loads = 0;
  const load = () => {
    loads++;
    return Promise.resolve([
      { path: "/image.png", bytes: new Uint8Array([9]) },
    ]);
  };
  const first = await cache.load("a", load);
  (first[0] as { bytes: Uint8Array }).bytes[0] = 1;
  expect((await cache.load("a", load))[0]).toMatchObject({
    bytes: new Uint8Array([9]),
  });
  expect(loads).toBe(1);
  await cache.load("b", load);
  await cache.load("a", load);
  expect(loads).toBe(3);
});

it("answers a package that just failed at once, tries again after 30 s, and logs why it was skipped", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    let status = 503;
    let requests = 0;
    const options = {
      baseUrl: BASE,
      integrity: PROBE_INTEGRITY,
      fetch: (async () => {
        requests++;
        return new Response(status === 200 ? PROBE_GZ : new Uint8Array([1]), {
          status: status === 503 ? 503 : 200,
        });
      }) as unknown as typeof fetch,
    };
    const resolves = async () =>
      (await prewarmRegistry([PROBE_SPEC], options)).resolve(PROBE_SPEC) !==
      null;
    expect(await resolves()).toBe(false);
    expect(await resolves()).toBe(false);
    expect(requests).toBe(1);
    vi.advanceTimersByTime(30_000);
    status = 0; // reachable again, but with other bytes than the manifest pins
    expect(await resolves()).toBe(false);
    expect(requests).toBe(2);
    vi.advanceTimersByTime(30_000);
    status = 200;
    expect(await resolves()).toBe(true);
    expect(log.mock.calls).toEqual([
      [
        "[galley/compile] package @preview/probe:0.1.0 skipped: package fetch failed: HTTP 503",
      ],
      [
        "[galley/compile] package @preview/probe:0.1.0 skipped: package size mismatch",
      ],
    ]);
  } finally {
    log.mockRestore();
    vi.useRealTimers();
  }
});

it("does not remember a busy cache as a failed package", async () => {
  const { RegistryBusyError, ValidatedPackageCache } =
    await import("./registry-resolver.js");
  const cache = new ValidatedPackageCache(1024);
  await expect(
    cache.load("a", async () => {
      throw new RegistryBusyError();
    }),
  ).rejects.toThrow(/busy/);
  expect(await cache.load("a", async () => [])).toEqual([]);
});
