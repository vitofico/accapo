/**
 * Registry fetch + prewarm (roadmap #3 slice 5b, ADR-0016) — the network edge that
 * obtains a Typst Universe package and feeds the slice-5a security core. Because
 * typst.ts's package callback is SYNCHRONOUS, the flow is: scan a project's imports
 * → ASYNC `prewarmRegistry` (fetch + verify + extract each needed package into an
 * in-memory, ADR-0014-validated `FakeRegistry`) → compile with that synchronous
 * resolver.
 *
 * Security posture (Security-Analyst review, ADR-0016): the URL is built ONLY from
 * a validated `PackageSpec` + a fixed configured host (https, or http loopback for
 * the offline test fixture; no userinfo); redirects are rejected; the compressed
 * body is capped; an expected `{sha256,size}` is REQUIRED (fail closed when
 * absent); decompression is capped; the archive is parsed strictly; per-package
 * failures are omitted (the package simply won't resolve → compile fails closed);
 * errors are generic. Real fetching is opt-in (off until an operator configures a
 * base URL + integrity manifest).
 */
import {
  FakeRegistry,
  packageSpecString,
  parsePackageSpec,
  parsePackageImports,
  resolvePackagePaths,
  type PackageResolver,
  type PackageSpec,
  type PackageFile,
} from "@galley/compiler";
import {
  DEFAULT_ARCHIVE_LIMITS,
  gunzipWithCap,
  untarStrict,
  verifyIntegrity,
  type ArchiveLimits,
} from "./package-archive.js";
import { isBlockedRegistryHost } from "./registry-host-guard.js";

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

export class RegistryBusyError extends RegistryError {
  constructor() {
    super("package cache busy");
    this.name = "RegistryBusyError";
  }
}

/** Expected artifact integrity for one package (operator-supplied manifest). */
export interface IntegrityEntry {
  sha256: string;
  size: number;
}
/** `@ns/name:version` → expected integrity. A spec absent here cannot be fetched. */
export type IntegrityManifest = Record<string, IntegrityEntry>;

export interface RegistryFetchOptions {
  /** Fixed registry base URL (operator config); never derived from user input. */
  baseUrl: string;
  /** Required integrity manifest — a missing entry fails the fetch closed. */
  integrity: IntegrityManifest;
  /** Injected fetch (tests pass a fake / local fixture); defaults to global. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxCompressedBytes?: number;
  maxDecompressedBytes?: number;
  archiveLimits?: ArchiveLimits;
}

const DEFAULTS = {
  timeoutMs: 15_000,
  maxCompressedBytes: 4 * 1024 * 1024,
  maxDecompressedBytes: 8 * 1024 * 1024,
};

/** Validate the operator's base URL: https, or http loopback (test fixture). No userinfo. */
function assertSafeBase(baseUrl: string): void {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new RegistryError("invalid registry base URL");
  }
  if (u.username || u.password)
    throw new RegistryError("registry base URL must not contain credentials");
  // SSRF defense-in-depth (#22.2): a link-local / cloud-metadata destination is
  // NEVER a legitimate registry — refuse it regardless of scheme (a metadata IP
  // over https is still a metadata IP). Applied before the scheme split so it also
  // covers an https metadata base. Loopback / RFC1918 are intentionally NOT blocked
  // here (see registry-host-guard.ts); the DNS-rebind residual is an infra concern.
  if (isBlockedRegistryHost(u.hostname)) {
    throw new RegistryError("registry base URL host is not allowed");
  }
  if (u.protocol === "https:") return;
  const loopback =
    u.hostname === "127.0.0.1" ||
    u.hostname === "localhost" ||
    u.hostname === "[::1]";
  if (u.protocol === "http:" && loopback) return;
  throw new RegistryError(
    "registry base URL must be https (http allowed only for loopback)",
  );
}

/** Network-edge options shared by the runtime fetch and the manifest builder. */
export interface ArtifactFetchOptions {
  /** Fixed registry base URL (operator config); never derived from user input. */
  baseUrl: string;
  /** Injected fetch (tests pass a fake / local fixture); defaults to global. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxCompressedBytes?: number;
}

/**
 * The audited network edge: fetch ONE package's RAW `.tar.gz` bytes and nothing
 * more (no hashing, no decompress). The URL is built ONLY from the validated spec
 * (`@preview/<name>-<version>.tar.gz`) + the fixed configured base; redirects are
 * rejected (`redirect:"manual"` → only an exact 200 passes), the compressed body
 * is size-capped, and the request is abort-timed. Shared so the runtime resolver
 * (which verifies a KNOWN hash) and the manifest builder (which COMPUTES the hash)
 * traverse one identical, security-reviewed path. Throws `RegistryError` on any
 * network/transport failure — every caller fails closed.
 */
export async function fetchRegistryArtifact(
  spec: PackageSpec,
  options: ArtifactFetchOptions,
): Promise<Uint8Array> {
  if (spec.namespace !== "preview")
    throw new RegistryError("only the @preview namespace is supported");
  // Defense in depth at the URL-construction site: the spec must round-trip through
  // the strict parser, so `name`/`version` can carry no path/scheme/traversal even
  // if a caller hands this exported function an unvalidated PackageSpec.
  if (!parsePackageSpec(packageSpecString(spec)))
    throw new RegistryError("invalid package spec");
  assertSafeBase(options.baseUrl);

  const maxCompressed =
    options.maxCompressedBytes ?? DEFAULTS.maxCompressedBytes;
  const url = `${options.baseUrl.replace(/\/+$/, "")}/preview/${spec.name}-${spec.version}.tar.gz`;
  const doFetch = options.fetch ?? fetch;
  const controller = new AbortController();
  // ONE deadline covers both the response headers AND the body read, so a
  // slow-drip body can't outlast the timeout (clearing it before arrayBuffer()
  // would leave the body read unbounded).
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULTS.timeoutMs,
  );
  try {
    const res = await doFetch(url, {
      redirect: "manual",
      signal: controller.signal,
    });
    // redirect:"manual" surfaces a 3xx as the response; only an exact 200 is allowed.
    if (res.status !== 200)
      throw new RegistryError(`package fetch failed: HTTP ${res.status}`);
    // Reject an over-cap body up front when the server declares its length…
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxCompressed) {
      throw new RegistryError("compressed package too large");
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    // …and again after reading, in case Content-Length was absent or lied.
    if (bytes.length > maxCompressed)
      throw new RegistryError("compressed package too large");
    return bytes;
  } catch (err) {
    if (err instanceof RegistryError) throw err; // preserve specific reasons (e.g. "too large")
    throw new RegistryError(
      controller.signal.aborted
        ? "package fetch failed: timeout"
        : "package fetch failed",
    ); // network/transport → generic
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch, integrity-verify, decompress, and strictly extract ONE package's files.
 * Returns raw `{path,text}` (still re-validated by `resolvePackagePaths` later).
 * Throws `RegistryError`/`ArchiveError` on any failure — the caller fails closed.
 */
export async function fetchPackageFiles(
  spec: PackageSpec,
  options: RegistryFetchOptions,
): Promise<PackageFile[]> {
  // Namespace BEFORE the integrity lookup so a non-preview spec reports as such
  // (it would ALSO miss the manifest, but the namespace reason is the precise one).
  if (spec.namespace !== "preview")
    throw new RegistryError("only the @preview namespace is supported");
  const expected = options.integrity[packageSpecString(spec)];
  if (!expected) throw new RegistryError("no integrity entry for package"); // fail closed

  const bytes = await fetchRegistryArtifact(spec, options);
  verifyIntegrity(bytes, expected); // throws on size/hash mismatch
  const tar = await gunzipWithCap(
    bytes,
    options.maxDecompressedBytes ?? DEFAULTS.maxDecompressedBytes,
  );
  return untarStrict(
    tar,
    options.archiveLimits ?? DEFAULT_ARCHIVE_LIMITS,
    true,
  );
}

export interface PrewarmOptions extends RegistryFetchOptions {
  /** Trusted worker bridge; operators' fetch/validation configuration stays in parent. */
  loadPackageFiles?: (spec: PackageSpec) => Promise<PackageFile[]>;
  /** Max distinct packages fetched per request (DoS guard). */
  maxPackages?: number;
}

const DEFAULT_MAX_PACKAGES = 64;
const FAILED_LOAD_TTL_MS = 30_000;

/** Verified bounded artifact LRU. Inline engines use it directly; production
 * per-job workers request files from the same cache owned by their parent. */
export class ValidatedPackageCache {
  private entries = new Map<string, { files: PackageFile[]; bytes: number }>();
  private pending = new Map<string, Promise<PackageFile[]>>();
  /** Recent failures, answered at once: a slow registry must not hold up every compile. */
  private failed = new Map<string, { error: unknown; until: number }>();
  private bytes = 0;
  constructor(
    private readonly maxBytes = 32 * 1024 * 1024,
    private readonly maxLoads = 8,
    private readonly maxEntries = 128,
  ) {}
  async load(
    key: string,
    fetchFiles: () => Promise<PackageFile[]>,
  ): Promise<PackageFile[]> {
    const cached = this.entries.get(key);
    if (cached) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return clonePackageFiles(cached.files);
    }
    const failed = this.failed.get(key);
    if (failed) {
      if (Date.now() < failed.until) throw failed.error;
      this.failed.delete(key);
    }
    let pending = this.pending.get(key);
    if (!pending) {
      if (this.pending.size >= this.maxLoads) throw new RegistryBusyError();
      pending = fetchFiles()
        .then((files) => {
          const bytes = files.reduce(
            (n, file) =>
              n +
              Buffer.byteLength(file.path) +
              64 +
              ("text" in file
                ? Buffer.byteLength(file.text)
                : file.bytes.byteLength),
            0,
          );
          if (bytes <= this.maxBytes) {
            while (
              (this.bytes + bytes > this.maxBytes ||
                this.entries.size >= this.maxEntries) &&
              this.entries.size
            ) {
              const first = this.entries.keys().next().value!;
              this.bytes -= this.entries.get(first)!.bytes;
              this.entries.delete(first);
            }
            this.entries.set(key, { files: clonePackageFiles(files), bytes });
            this.bytes += bytes;
          }
          return files;
        })
        .catch((error: unknown) => {
          if (!(error instanceof RegistryBusyError)) {
            if (this.failed.size >= this.maxEntries)
              this.failed.delete(this.failed.keys().next().value!);
            this.failed.set(key, {
              error,
              until: Date.now() + FAILED_LOAD_TTL_MS,
            });
          }
          throw error;
        })
        .finally(() => this.pending.delete(key));
      this.pending.set(key, pending);
    }
    return clonePackageFiles(await pending);
  }
}
function clonePackageFiles(files: PackageFile[]): PackageFile[] {
  return files.map((file) =>
    "text" in file ? { ...file } : { ...file, bytes: file.bytes.slice() },
  );
}
const packageCache = new ValidatedPackageCache();
const fetchIds = new WeakMap<typeof fetch, number>();
let nextFetchId = 0;
function packageCacheKey(spec: PackageSpec, options: PrewarmOptions): string {
  const fetcher = options.fetch ?? globalThis.fetch;
  let id = fetchIds.get(fetcher);
  if (id === undefined) {
    id = ++nextFetchId;
    fetchIds.set(fetcher, id);
  }
  return JSON.stringify([
    options.baseUrl,
    packageSpecString(spec),
    options.integrity[packageSpecString(spec)],
    options.maxCompressedBytes,
    options.maxDecompressedBytes,
    options.archiveLimits,
    id,
  ]);
}

/** Parent and inline callers share the exact same fully validated artifact edge. */
export function loadValidatedPackageFiles(
  spec: PackageSpec,
  options: PrewarmOptions,
): Promise<PackageFile[]> {
  return packageCache.load(packageCacheKey(spec, options), async () => {
    try {
      const fetched = await fetchPackageFiles(spec, options);
      resolvePackagePaths(spec, fetched);
      return fetched;
    } catch (error) {
      // The document only shows "package not found". These messages name the check
      // that failed and at most a file of the package, never an address.
      console.error(
        `[galley/compile] package ${packageSpecString(spec)} skipped: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      throw error;
    }
  });
}

/**
 * Fetch every requested spec and build a SYNCHRONOUS `PackageResolver` (a
 * `FakeRegistry`, which re-validates each package through `resolvePackagePaths`).
 * A package that fails to fetch/verify/validate is **omitted** — it simply won't
 * resolve, so the compile fails closed for imports of it (never a partial/poisoned
 * cache). Order-stable, deduplicated, count-capped.
 */
export async function prewarmRegistry(
  specs: PackageSpec[],
  options: PrewarmOptions,
): Promise<PackageResolver> {
  const seen = new Set<string>();
  const unique: PackageSpec[] = [];
  for (const spec of specs) {
    const key = packageSpecString(spec);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(spec);
    if (unique.length >= (options.maxPackages ?? DEFAULT_MAX_PACKAGES)) break;
  }

  const entries: Record<string, PackageFile[]> = {};
  for (const spec of unique) {
    try {
      const files = options.loadPackageFiles
        ? await options.loadPackageFiles(spec)
        : await loadValidatedPackageFiles(spec, options);
      resolvePackagePaths(spec, files); // child independently revalidates the paths/shape
      entries[packageSpecString(spec)] = files;
      for (const file of files) {
        if (!("text" in file) || !file.path.endsWith(".typ")) continue;
        for (const dep of parsePackageImports(file.text)) {
          const key = packageSpecString(dep);
          if (
            seen.has(key) ||
            unique.length >= (options.maxPackages ?? DEFAULT_MAX_PACKAGES)
          )
            continue;
          seen.add(key);
          unique.push(dep);
        }
      }
    } catch (error) {
      if (error instanceof RegistryBusyError) throw error;
      // Fail closed for this package: leave it out of the resolver.
    }
  }
  return new FakeRegistry(entries);
}
