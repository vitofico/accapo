import { it, expect, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsProjectStore } from "@galley/persistence";
import { AggregateStorageQuota } from "./aggregate-storage-quota.js";

/** Counts project lookups and Git lstat requests at the quota API boundary.
 * The host filesystem, cache state and concurrent load affect wall time. */
it.skipIf(process.env.BENCH !== "1")(
  "measures warm quota checks with unrelated Git rooms",
  async () => {
    const rows = [];
    for (const unrelated of [10, 1000]) {
      const root = await mkdtemp(join(tmpdir(), "quota-scale-"));
      try {
        const projects = new FsProjectStore(root);
        for (let i = 0; i <= unrelated; i++) {
          const id = "room" + i;
          await projects.createProject({ id, name: id, ownerId: "user" + i });
          await mkdir(join(root, "git", id), { recursive: true });
          await writeFile(join(root, "git", id, "revision"), "12345");
        }
        const quota = new AggregateStorageQuota({
          dataDir: root,
          persistDir: root,
          policy: async () => ({
            maxBytes: 10,
            expiresAt: Date.now() + 60_000,
          }),
        });
        await quota.getCaps("room0");
        const probes = quota as unknown as {
          owner(id: string): Promise<string>;
          diskBytes(path: string): Promise<number>;
        };
        const git = vi.spyOn(probes, "diskBytes");
        const lookup = vi.spyOn(probes, "owner");
        const times: number[] = [];
        for (let sample = 0; sample < 20; sample++) {
          const start = performance.now();
          const release = await quota.reserve("room0", 5);
          times.push(performance.now() - start);
          expect(quota.allowGrowth("room0", 1)).toBe(false);
          release();
        }
        times.sort((a, b) => a - b);
        const own = join(root, "git", "room0");
        const other = git.mock.calls.filter(
          ([path]) => path !== own && path !== join(own, "revision"),
        );
        expect(other).toHaveLength(0);
        rows.push({
          unrelated,
          samples: times.length,
          p95ms: times[18],
          gitPathChecksPerRefresh: git.mock.calls.length / times.length,
          unrelatedGitPathChecks: other.length,
          ownershipLookupsPerRefresh: lookup.mock.calls.length / times.length,
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
    if (process.env.BENCH_OUTPUT)
      await writeFile(process.env.BENCH_OUTPUT, JSON.stringify(rows, null, 2));
  },
  120_000,
);
