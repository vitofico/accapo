import { expect, it } from "vitest";
import { buildDeviceDataExport } from "./account-device-data.js";
it("exports every explicitly inventoried project and records partial failure without claiming server operations", async () => {
  const result = await buildDeviceDataExport(
    [
      { id: "local", name: "Device draft", ownerId: "u" },
      { id: "missing", name: "Missing draft", ownerId: "u" },
    ],
    {
      exportProject: async (project) => {
        if (project.id === "missing") throw new Error("Missing bytes");
        return new Uint8Array([1, 2, 3]);
      },
    },
  );
  expect(result.bytes.length).toBeGreaterThan(3);
  expect(result.receipt.completed.map((p) => p.projectId)).toEqual(["local"]);
  expect(result.receipt.failed).toEqual([
    { projectId: "missing", name: "Missing draft", error: "Missing bytes" },
  ]);
  expect(result.receipt.serverExport).toBe("not requested");
  expect(result.receipt.accountClosure).toBe("not requested");
});

import { vi } from "vitest";
import * as Y from "yjs";
import { CollabProject } from "@galley/collab";
import { prepareDeviceProjectExport } from "./account-device-data.js";
import { readProjectArchive } from "./components/native-project-import.js";
import type { LiveProjectDraft } from "./project-live-sessions.js";
const author = { kind: "human", userId: "backup" } as const;
function fixture() {
  const live = new CollabProject();
  const main = live.create("/main.typ", "Persisted text", author);
  live.setMain(main, author);
  const persisted = Y.encodeStateAsUpdate(live.doc);
  const destroy = vi.fn(),
    flush = vi.fn();
  const session: LiveProjectDraft = {
    project: live,
    whenReady: Promise.resolve(),
    persistence: {
      whenSynced: Promise.resolve(),
      destroy,
      flush,
      getState: () => ({
        hydrated: true,
        revision: 2,
        committedRevision: 1,
        error: "forced write failure",
      }),
    },
  };
  const deps = {
    sessions: () => [session],
    openDraft: (_name: string, doc: Y.Doc) => {
      Y.applyUpdate(doc, persisted);
      return { whenSynced: Promise.resolve(), destroy() {} };
    },
    openBlobs: () => ({ get: async () => undefined, close: async () => {} }),
    history: async () => [],
  };
  return { live, main, session, deps, destroy, flush };
}

it("backs up failed/pending live writes and deletion-only revisions without touching open sessions", async () => {
  const f = fixture();
  f.live.fileText(f.main)!.delete(0, 10); // Only deletions: state vector alone does not advance.
  f.live.fileText(f.main)!.insert(0, "Unsaved");
  const prepared = await prepareDeviceProjectExport(
    { id: "live", name: "Live", ownerId: "u" },
    f.deps,
  );
  const restored = await readProjectArchive(prepared.bytes, "device.tar");
  expect(restored.files.find((file) => file.path === "/main.typ")?.text).toBe(
    "Unsavedtext",
  );
  expect(f.destroy).not.toHaveBeenCalled();
  expect(f.flush).not.toHaveBeenCalled();
  expect(f.live.getFile(f.main)?.text).toBe("Unsavedtext");
  f.live.fileText(f.main)!.delete(0, 1);
  expect(() => prepared.assertCurrent()).toThrow("changed");
  f.live.destroy();
});

it("refuses a success receipt if live text changes while assets/history are prepared", async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const preparing = prepareDeviceProjectExport(
    { id: "live", name: "Live", ownerId: "u" },
    {
      ...f.deps,
      history: async () => {
        await gate;
        return [];
      },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  f.live.fileText(f.main)!.delete(0, 1);
  release();
  await expect(preparing).rejects.toThrow("changed");
  expect(f.destroy).not.toHaveBeenCalled();
  f.live.destroy();
});

it("does not claim complete recovery for a cached draft whose original history never hydrated", async () => {
  const f = fixture();
  f.session.persistence!.getState = () => ({
    hydrated: false,
    revision: 1,
    committedRevision: 0,
    error: "load failed",
  });
  await expect(
    prepareDeviceProjectExport(
      { id: "live", name: "Live", ownerId: "u" },
      f.deps,
    ),
  ).rejects.toThrow("not loaded");
  expect(f.destroy).not.toHaveBeenCalled();
  f.live.destroy();
});

it("rechecks an earlier project's live watermark before completing a multi-project receipt", async () => {
  const f = fixture();
  const result = await buildDeviceDataExport(
    [
      { id: "live", name: "Live", ownerId: "u" },
      { id: "later", name: "Later", ownerId: "u" },
    ],
    {
      prepareProject: async (project) => {
        if (project.id === "live")
          return prepareDeviceProjectExport(project, f.deps);
        f.live.fileText(f.main)!.delete(0, 1);
        return {
          bytes: new Uint8Array([1]),
          liveRevisions: [],
          assertCurrent() {},
        };
      },
    },
  );
  expect(result.receipt.completed.map((project) => project.projectId)).toEqual([
    "later",
  ]);
  expect(result.receipt.failed).toMatchObject([
    { projectId: "live", error: expect.stringContaining("changed") },
  ]);
  f.live.destroy();
});
