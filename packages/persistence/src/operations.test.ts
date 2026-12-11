import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cachedReadiness,
  storageReady,
  storageIdentity,
  operationalResponse,
  createOperationMetrics,
} from "./operations.js";

describe("operational dependency probes", () => {
  it("fails a missing or quarantined mount and recovers; static installs need no mounts", async () => {
    const root = await mkdtemp(join(tmpdir(), "galley-ops-"));
    try {
      const path = join(root, "data");
      expect(await storageReady([])).toBe(true);
      expect(await storageReady([{ path }])).toBe(false);
      await mkdir(path);
      expect(await storageReady([{ path, writable: true }])).toBe(true);
      await writeFile(join(path, "RESTORE-QUARANTINE.json"), "{}");
      expect(await storageReady([{ path }])).toBe(false);
      await rm(join(path, "RESTORE-QUARANTINE.json"));
      expect(await storageReady([{ path }])).toBe(true);
      expect(await storageIdentity(path)).toBeNull();
      await writeFile(join(path, ".galley-installation-id"), "a".repeat(64));
      expect(await storageIdentity(path)).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("coalesces polls, catches failures and times out a stuck dependency", async () => {
    let calls = 0;
    const probe = cachedReadiness(async () => {
      calls++;
      throw Error("private document text");
    });
    expect(await Promise.all([probe(), probe()])).toEqual([false, false]);
    expect(await probe()).toBe(false);
    expect(calls).toBe(1);
    let stuckCalls = 0;
    const stuck = cachedReadiness(
      () => {
        stuckCalls++;
        return new Promise(() => {});
      },
      0,
      5,
    );
    expect(await stuck()).toBe(false);
    expect(await stuck()).toBe(false);
    expect(stuckCalls).toBe(1); // Timed-out work must not accumulate on every subsequent poll.
  });
  it("keeps diagnostics opt-in and content-free, and completes a sample only once", async () => {
    let clock = 0;
    const metrics = createOperationMetrics(() => clock);
    const finish = metrics.begin();
    clock = 42;
    finish(false);
    finish(true);
    metrics.refuse();
    const options = { token: "private-token", metrics: metrics.snapshot };
    expect((await operationalResponse("/metrics", null, options))?.status).toBe(
      404,
    );
    const response = await operationalResponse(
      "/metrics",
      "Bearer private-token",
      options,
    );
    const text = await response!.text();
    expect(JSON.parse(text)).toEqual({
      active: 0,
      completed: 1,
      failed: 1,
      refused: 1,
      durationMs: 42,
      maxDurationMs: 42,
    });
    expect(text).not.toContain("private-token");
  });
});
