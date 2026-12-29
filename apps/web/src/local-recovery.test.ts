import { afterEach, describe, expect, it, vi } from "vitest";
import { CollabProject } from "@galley/collab";
import { checkSession } from "./auth-gate.js";
import { scheduleSnapshots } from "./auto-snapshot.js";
import { linkStatusCue } from "./link-status.js";
import {
  installDraftLifecycle,
  registerLiveProjectSession,
} from "./project-live-sessions.js";
import {
  deletionIntent,
  finishDeletion,
  finishRemoteDeletion,
  journalAvailable,
  pendingProjectDeletions,
  recordDeletion,
} from "./project-deletion.js";
import { durabilityStatus } from "./storage-durability.js";
import {
  keepVerifiedLocalCopy,
  registerRestoredProject,
  restoreServerCopy,
  uploadServerCopy,
} from "./server-copy.js";

const probe = vi.hoisted(() => vi.fn(async (_project: CollabProject) => true));
const copyAssets = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));

vi.mock("./server-copy-assets.js", () => ({ syncCopyAssets: copyAssets }));

vi.mock("./hosted-connector.js", async (original) => ({
  ...(await original<typeof import("./hosted-connector.js")>()),
  openConnectorReplica(project: CollabProject) {
    project.doc.getText("draft").insert(0, "Restored");
    return {
      onSynced(ready: () => void) {
        ready();
        return () => {};
      },
      destroy() {},
      confirmPersisted: () => probe(project),
    };
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("device recovery", () => {
  it.each(["stale", "reconnecting"] as const)(
    "avoids saved or reload claims while %s with a pending write",
    (phase) => {
      expect(linkStatusCue(phase, false)?.message).not.toMatch(/saved|reload/i);
      expect(linkStatusCue(phase, true)?.message).toContain("saved");
    },
  );

  it("distinguishes a stalled identity response, outage and signed-out status", async () => {
    vi.useFakeTimers();
    const attempt = checkSession(
      async () => ({
        status: 200,
        ok: true,
        json: () => new Promise(() => {}),
      }),
      500,
    );
    await vi.advanceTimersByTimeAsync(500);
    expect((await attempt).kind).toBe("unavailable");
    expect(
      (await checkSession(async () => new Response(null, { status: 503 })))
        .kind,
    ).toBe("unavailable");
    expect(
      (await checkSession(async () => new Response(null, { status: 401 })))
        .kind,
    ).toBe("unauthenticated");
  });

  it("requires the original account and both requested services before any remote cleanup", async () => {
    const intent = {
      remote: true,
      phase: "confirmed",
      targets: { account: "alice", sharing: true, replica: true },
    } as const;
    const share = vi.fn(async () => null);
    const erase = vi.fn(async () => null);
    for (const attempt of [
      () => finishRemoteDeletion(intent, "p", "alice", share, undefined),
      () => finishRemoteDeletion(intent, "p", "alice", undefined, erase),
      () => finishRemoteDeletion(intent, "p", "bob", share, erase),
    ])
      await expect(attempt()).rejects.toThrow("Project kept");
    expect(share).not.toHaveBeenCalled();
    expect(erase).not.toHaveBeenCalled();
    await finishRemoteDeletion(intent, "p", "alice", share, erase);
    expect(share).toHaveBeenCalledOnce();
    expect(erase).toHaveBeenCalledOnce();
  });

  it("keeps the original deletion scope and phase through retries", () => {
    const rows = new Map<string, string>();
    const storage = {
      getItem: (key: string) => rows.get(key) ?? null,
      setItem: (key: string, value: string) => {
        rows.set(key, value);
      },
      removeItem: (key: string) => {
        rows.delete(key);
      },
    };
    recordDeletion("p", { remote: true, phase: "confirmed" }, storage);
    expect(() =>
      recordDeletion("p", { remote: false, phase: "local" }, storage),
    ).toThrow(/existing deletion/);
    recordDeletion("p", { remote: true, phase: "registry" }, storage);
    expect(deletionIntent("p", storage)).toEqual({
      remote: true,
      phase: "registry",
    });
    finishDeletion("p", storage);
    expect(pendingProjectDeletions(storage)).toEqual([]);
  });

  it("survives missing localStorage and preserves a pressure warning", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(journalAvailable()).toBe(false);
    expect(pendingProjectDeletions()).toEqual([]);
    const estimate = { usageBytes: 95, quotaBytes: 100, percent: 0.95 };
    expect(
      durabilityStatus({ persistState: "unsupported", estimate }).nudgeBackup,
    ).toBe(true);
    expect(
      durabilityStatus({ persistState: "unsupported", estimate: null }).level,
    ).toBe("unknown");
  });

  it("flushes hidden sessions and keeps a leave warning until their revision commits", () => {
    const project = new CollabProject();
    const win = new EventTarget() as Window;
    const doc = Object.assign(new EventTarget(), {
      visibilityState: "hidden",
    }) as Document;
    const state = {
      revision: 0,
      committedRevision: 0,
      hydrated: true,
      error: null,
    };
    const flush = vi.fn(async () => {
      throw new Error("aborted");
    });
    let notify = () => {};
    const unregister = registerLiveProjectSession("p", {
      project,
      whenReady: Promise.resolve(),
      persistence: {
        whenSynced: Promise.resolve(),
        destroy() {},
        flush,
        getState: () => state,
        subscribe(fn) {
          notify = fn;
          return () => {};
        },
      },
    });
    const dispose = installDraftLifecycle(win, doc);
    const leave = () =>
      win.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    try {
      expect(leave()).toBe(true);
      state.revision++;
      notify();
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(flush).toHaveBeenCalledOnce();
      expect(leave()).toBe(false);
      state.committedRevision++;
      notify();
      expect(leave()).toBe(true);
    } finally {
      dispose();
      unregister();
      project.destroy();
    }
  });

  it("captures during continuous writing and backs off after an abort", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => true).mockResolvedValueOnce(false);
    const scheduler = scheduleSnapshots(
      { enabled: true, intervalMs: 3000, editThreshold: 4 },
      save,
    );
    const tick = async (count: number) => {
      for (let i = 0; i < count; i++) {
        scheduler.edit();
        await vi.advanceTimersByTimeAsync(250);
      }
    };
    await tick(40);
    expect(save).toHaveBeenCalledTimes(1);
    await tick(40);
    expect(save.mock.calls.length).toBeGreaterThan(2);
    scheduler.stop();
  });

  it("lets a large copy finish while assets keep arriving and stops a stalled one", async () => {
    vi.useFakeTimers();
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const transfer = (durations: number[]) => async (...args: unknown[]) => {
      const signal = args[5] as AbortSignal;
      const onCompleted = args.at(-1) as () => void;
      for (const ms of durations) {
        await wait(ms);
        signal.throwIfAborted();
        onCompleted();
      }
    };
    const upload = () => uploadServerCopy(
      { id: "p", name: "Large" },
      { roomId: "room", kind: "copy", projectId: "p", name: "Large" },
      "ws://localhost",
      {
        draftStore: (_name, doc) => {
          doc.getText("draft").insert(0, "Held");
          return { whenSynced: Promise.resolve(), destroy() {} };
        },
        fetchImpl: async () => new Response("{}", { status: 200 }),
      },
    );
    copyAssets.mockImplementationOnce(transfer(Array(5).fill(20_000)));
    const large = upload();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await large).toBe("synced");
    copyAssets.mockImplementationOnce(transfer([20_000, 31_000]));
    const stalled = upload();
    await vi.advanceTimersByTimeAsync(51_000);
    expect(await stalled).toBe("assets");
  });

  it("only requests removal of the exact replica whose text committed locally", async () => {
    let committed = "";
    const sent: unknown[] = [];
    const result = await keepVerifiedLocalCopy(
      { roomId: "room", kind: "copy", projectId: "p" },
      "ws://localhost",
      {
        draftStore: (_name, doc) => ({
          whenSynced: Promise.resolve(),
          destroy() {},
          flush: async () => {
            committed = doc.getText("draft").toString();
          },
        }),
        fetchImpl: async (_path, init) => {
          sent.push({ committed, body: JSON.parse(init?.body ?? "{}") });
          return new Response("{}", { status: 200 });
        },
      },
    );
    expect(result).toEqual({ ok: true });
    expect(sent).toMatchObject([
      {
        committed: "Restored",
        body: { projectId: "p", localOnly: true, expectedRoom: "room" },
      },
    ]);
  });

  it("does not submit an opt-out when another writer changed the checked copy", async () => {
    probe.mockImplementationOnce(async (project) => {
      project.doc.getText("draft").insert(0, "later");
      return true;
    });
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    const result = await keepVerifiedLocalCopy(
      { roomId: "room", kind: "copy", projectId: "p" },
      "ws://localhost",
      {
        draftStore: () => ({
          whenSynced: Promise.resolve(),
          flush: async () => {},
          destroy() {},
        }),
        fetchImpl,
      },
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/changed/),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("cannot announce a restore before its write commits", async () => {
    let abort!: (e: Error) => void;
    const pending = new Promise<void>((_, reject) => {
      abort = reject;
    });
    const flush = vi.fn(() => pending);
    const destroy = vi.fn();
    const result = restoreServerCopy(
      { roomId: "room", kind: "copy", projectId: "p" },
      "ws://localhost",
      {
        draftStore: () => ({ whenSynced: Promise.resolve(), flush, destroy }),
      },
    );
    await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect(destroy).not.toHaveBeenCalled();
    abort(new Error("quota"));
    expect(await result).toBe("failed");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it.each(["createProject", "updateProject", "addMember"] as const)(
    "surfaces %s failures after restore",
    async (operation) => {
      const store = {
        getProject: vi.fn(async () => (operation === "addMember" ? {} : null)),
        createProject: vi.fn(),
        updateProject: vi.fn(),
        addMember: vi.fn(),
      };
      store[operation].mockRejectedValue(new Error(operation));
      await expect(
        registerRestoredProject(
          store as unknown as Parameters<typeof registerRestoredProject>[0],
          { projectId: "test" },
          "owner",
        ),
      ).rejects.toThrow(operation);
      if (operation === "addMember")
        expect(store.createProject).not.toHaveBeenCalled();
    },
  );
});
