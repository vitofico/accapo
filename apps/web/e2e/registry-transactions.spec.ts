import { test, expect } from "@playwright/test";
import { build } from "vite";
import { fileURLToPath } from "node:url";

// Exercise the real stores in browser IDB without shipping production test hooks.
let bundle: string;
test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(
          new URL("./fixtures/storage/entry.ts", import.meta.url),
        ),
        name: "StorageTest",
        formats: ["iife"],
      },
    },
  });
  const output = Array.isArray(built) ? built[0]! : built;
  if (!("output" in output) || output.output[0]?.type !== "chunk")
    throw new Error("Missing storage test bundle");
  bundle = output.output[0].code;
});
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.route("**/__storage-test.js", (route) =>
    route.fulfill({ contentType: "application/javascript", body: bundle }),
  );
  await page.addScriptTag({ url: "/__storage-test.js" });
});

test("registry upgrade, independent writes, atomic owner rollback and future rows", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { IdbProjectStore, IndexeddbKeyValueBackend } = (window as any)
      .StorageTest;
    const name = "registry-transactions-test";
    await new Promise<void>((ok, fail) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => {
        r.result
          .createObjectStore("projects", { keyPath: "id" })
          .put({ id: "legacy", name: "Old", ownerId: "alice" });
        r.result.createObjectStore("members", { keyPath: "key" });
      };
      r.onsuccess = () => {
        r.result.close();
        ok();
      };
      r.onerror = () => fail(r.error);
    });
    const backend = new IndexeddbKeyValueBackend(name);
    const a = new IdbProjectStore({ backend });
    const b = new IdbProjectStore({
      backend: new IndexeddbKeyValueBackend(name),
    });
    await Promise.all([
      a.getProject("legacy"),
      a.updateProject("legacy", { name: "New" }),
      b.updateProject("legacy", { tags: ["draft"] }),
      b.updateProject("legacy", { archived: true }),
    ]);
    const original = backend.transaction.bind(backend);
    let failOwner = true;
    backend.transaction = (
      stores: string[],
      mode: IDBTransactionMode,
      body: any,
    ) =>
      original(stores, mode, (tx: any) =>
        body({
          ...tx,
          put: async (store: string, key: string, value: any) => {
            await tx.put(store, key, value);
            if (failOwner && store === "members")
              throw new Error("after request success");
          },
        }),
      );
    let rejected = false;
    try {
      await a.createProject({ id: "retry", name: "Retry", ownerId: "alice" });
    } catch {
      rejected = true;
    }
    const absent = (await a.getProject("retry")) === null;
    failOwner = false;
    await a.createProject({ id: "retry", name: "Retry", ownerId: "alice" });
    const future = {
      id: "future",
      ownerId: "alice",
      name: "Future",
      schemaVersion: 99,
      extra: [1, { data: "preserved" }],
    };
    await backend.put("projects", "future", future);
    for (const patch of [{ name: "Wrong" }, { archived: true }]) {
      try {
        await a.updateProject("future", patch);
      } catch {
        /* expected */
      }
    }
    return {
      project: await a.getProject("legacy"),
      rejected,
      absent,
      visible: (await a.listProjectsForUser("alice")).length,
      future:
        JSON.stringify(await backend.get("projects", "future")) ===
        JSON.stringify(future),
    };
  });
  expect(result).toMatchObject({
    project: { name: "New", tags: ["draft"], archived: true },
    rejected: true,
    absent: true,
    visible: 1,
    future: true,
  });
});

test("10,000 history rows use a bounded cursor page and concurrent saves allocate unique sequences", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { IdbVersionStore, IndexeddbKeyValueBackend, VERSION_STORES } = (
      window as any
    ).StorageTest;
    const backend = new IndexeddbKeyValueBackend(
      "version-page-test",
      indexedDB,
      VERSION_STORES,
    );
    await backend.transaction(["versions"], "readwrite", async (tx: any) => {
      for (let seq = 0; seq < 10_000; seq++)
        await tx.put("versions", `v${seq}`, {
          id: `v${seq}`,
          projectId: seq % 2 ? "other" : "mine",
          name: `v${seq}`,
          seq,
        });
    });
    let rowsRead = 0;
    const originalCursor = IDBIndex.prototype.openCursor;
    IDBIndex.prototype.openCursor = function (...args) {
      const request = originalCursor.apply(this, args);
      request.addEventListener("success", () => {
        if (request.result) rowsRead++;
      });
      return request;
    };
    const a = new IdbVersionStore({ backend, newId: () => "a" });
    const b = new IdbVersionStore({
      backend: new IndexeddbKeyValueBackend(
        "version-page-test",
        indexedDB,
        VERSION_STORES,
      ),
      newId: () => "b",
    });
    const first = await a.listVersionPage("mine", { limit: 25 });
    const pageRows = rowsRead;
    IDBIndex.prototype.openCursor = originalCursor;
    await Promise.all([
      a.createVersion("mine", { name: "a" }, []),
      b.createVersion("mine", { name: "b" }, []),
    ]);
    const second = await a.listVersionPage("mine", {
      limit: 25,
      after: first.nextCursor,
    });
    const seqs = [
      (await backend.get("versions", "a")).seq,
      (await backend.get("versions", "b")).seq,
    ].sort();
    return {
      pageRows,
      first: first.items.length,
      second: second.items.length,
      overlap: first.items.some((x: any) =>
        second.items.some((y: any) => x.id === y.id),
      ),
      seqs,
    };
  });
  expect(result).toEqual({
    pageRows: 26,
    first: 25,
    second: 25,
    overlap: false,
    seqs: [10000, 10001],
  });
});

test("explicit local cleanup is resumable when another tab holds the draft database", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { removeProjectLocalData, pendingProjectDeletions } = (window as any)
      .StorageTest;
    const name = "galley-local-project-v1-blocked-project";
    const held = await new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open(name, 1);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    let blocked = "";
    try {
      await removeProjectLocalData("blocked-project");
    } catch (error) {
      blocked = String(error);
    }
    const pending = pendingProjectDeletions().includes("blocked-project");
    held.close();
    await removeProjectLocalData("blocked-project");
    const databases = await indexedDB.databases();
    return {
      blocked,
      pending,
      done: !pendingProjectDeletions().includes("blocked-project"),
      removed: !databases.some(
        (db) => db.name === name || db.name === "galley.blobs.blocked-project",
      ),
    };
  });
  expect(result.blocked).toContain("Close other tabs");
  expect(result).toMatchObject({ pending: true, done: true, removed: true });
});

test("a legacy tab blocking upgrade reports a retryable failure and can be reopened", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { IndexeddbKeyValueBackend } = (window as any).StorageTest;
    const name = "held-open-registry";
    const old = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const backend = new IndexeddbKeyValueBackend(name);
    let error = "";
    try {
      await backend.get("projects", "x");
    } catch (reason) {
      error = String(reason);
    }
    old.close();
    return { error, value: await backend.get("projects", "x") };
  });
  expect(result.error).toContain("Close other Accapo tabs");
  expect(result.value).toBeNull();
});
