/** Content-free operational primitives for the Node services (never browser state). */
import { constants } from "node:fs";
import { access, readFile, stat, open, unlink } from "node:fs/promises";
import { createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { join } from "node:path";

export interface StorageDependency {
  path: string;
  writable?: boolean;
}
/** A missing mount is never recreated. Writable dependencies get a tiny fsync probe. */
export async function storageReady(
  dependencies: readonly StorageDependency[],
): Promise<boolean> {
  try {
    for (const dependency of dependencies) {
      if (!(await stat(dependency.path)).isDirectory()) return false;
      await access(
        dependency.path,
        constants.R_OK | (dependency.writable ? constants.W_OK : 0),
      );
      if (dependency.writable) {
        const probe = join(
          dependency.path,
          `.galley-readiness-${randomBytes(8).toString("hex")}`,
        );
        const file = await open(probe, "wx", 0o600);
        try {
          await file.writeFile("ready");
          await file.sync();
        } finally {
          await file.close();
          await unlink(probe);
        }
      }
      try {
        await access(join(dependency.path, "RESTORE-QUARANTINE.json"));
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Direct-port starts must also respect restore quarantine; probes alone are insufficient. */
export async function assertStorageNotQuarantined(
  directories: readonly string[],
): Promise<void> {
  for (const directory of directories) {
    try {
      await access(join(directory, "RESTORE-QUARANTINE.json"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    throw new Error(
      "Restored stores are quarantined; complete the documented offline reconciliation before starting services",
    );
  }
}

/** Cache a synthetic dependency probe; coalesce polls and bound their response time. */
export function cachedReadiness(
  check: () => Promise<boolean>,
  ttlMs = 2_000,
  timeoutMs = 1_000,
): () => Promise<boolean> {
  let cached = false;
  let expires = 0;
  let pending: Promise<boolean> | undefined;
  let checking = false;
  return async () => {
    if (pending) return pending;
    if (Date.now() < expires || checking) return cached;
    checking = true;
    const work = Promise.resolve()
      .then(check)
      .catch(() => false)
      .finally(() => {
        checking = false;
      });
    pending = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        cached = await Promise.race([
          work,
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs);
          }),
        ]);
        expires = Date.now() + ttlMs;
        return cached;
      } finally {
        if (timer) clearTimeout(timer);
        pending = undefined;
      }
    })();
    return pending;
  };
}

/** A random installation marker is provisioned out of band on the shared volume. */
export async function storageIdentity(
  directory: string | undefined,
): Promise<string | null> {
  if (!directory) return null;
  try {
    const marker = await readFile(
      join(directory, ".galley-installation-id"),
      "utf8",
    );
    if (!/^[a-f0-9]{64}\n?$/.test(marker)) return null;
    return createHash("sha256").update(marker.trim()).digest("hex");
  } catch {
    return null;
  }
}

export interface OperationalEndpoints {
  token?: string;
  installation?: () => Promise<unknown>;
  metrics?: () => unknown;
}
/** An explicit bearer token enables diagnostics. No paths, headers or content are logged. */
export async function operationalResponse(
  path: string,
  authorization: string | null | undefined,
  options: OperationalEndpoints,
): Promise<Response | null> {
  if (path !== "/metrics" && path !== "/internal/installation") return null;
  const expected = options.token?.trim();
  const supplied = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  const matches =
    expected &&
    timingSafeEqual(
      createHash("sha256").update(expected).digest(),
      createHash("sha256").update(supplied).digest(),
    );
  if (!matches) return new Response(null, { status: 404 });
  const data =
    path === "/metrics" ? options.metrics?.() : await options.installation?.();
  return data === undefined
    ? new Response(null, { status: 404 })
    : Response.json(data, { headers: { "cache-control": "no-store" } });
}

/** Fixed, aggregate fields only: callers cannot attach identifiers or arbitrary labels. */
export function createOperationMetrics(now: () => number = Date.now) {
  let active = 0,
    completed = 0,
    failed = 0,
    refused = 0,
    durationMs = 0,
    maxDurationMs = 0;
  return {
    refuse() {
      refused++;
    },
    begin() {
      active++;
      const start = now();
      let done = false;
      return (ok: boolean) => {
        if (done) return;
        done = true;
        active--;
        completed++;
        if (!ok) failed++;
        const elapsed = Math.max(0, now() - start);
        durationMs += elapsed;
        maxDurationMs = Math.max(maxDurationMs, elapsed);
      };
    },
    snapshot: () => ({
      active,
      completed,
      failed,
      refused,
      durationMs,
      maxDurationMs,
    }),
  };
}
