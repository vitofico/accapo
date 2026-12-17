import {
  CollabProject,
  addMessage,
  createThread,
  getComments,
  getThreads,
  registerAuthor,
  resolveThreadRange,
  setThreadStatus,
} from "@galley/collab";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { captureCompleteVersion } from "./complete-version.js";
import { readProjectArchive } from "./components/native-project-import.js";
import { InMemoryBlobBackend, PersistentBlobStore } from "./idb-blob-store.js";
import { persistReviewedProject } from "./import-create.js";
import { organizationBackup } from "./organization-backup.js";
import {
  captureCollaboration,
  validateCollaboration,
} from "./portable-collaboration.js";

const human = { kind: "human", userId: "writer", name: "Rosa" } as const;
const agent = { kind: "agent", runId: "run1" } as const;
const noBytes = async () => undefined;
const signal = new AbortController().signal;

function fixture() {
  const project = new CollabProject();
  registerAuthor(project, human);
  const main = project.create("/main.typ", "Hi 🐝", human);
  const notes = project.create("/notes", "old", human);
  project.setMain(main, human);
  const peer = new CollabProject();
  peer.applyUpdate(project.encodeState());
  registerAuthor(peer, agent);
  peer.fileText(main)!.insert(2, " there");
  project.applyUpdate(peer.encodeState());
  peer.destroy();
  const id = createThread(
    project,
    {
      fileId: main,
      ytext: project.fileText(main)!,
      from: 3,
      to: 8,
      anchorText: "there",
      body: "Check this",
    },
    human,
  );
  addMessage(project, id, "Done @Rosa", agent);
  setThreadStatus(project, id, "resolved", human);
  const text = project.fileText(notes)!;
  createThread(
    project,
    {
      fileId: notes,
      ytext: text,
      from: 0,
      to: 3,
      anchorText: "old",
      body: "An orphan",
    },
    human,
  );
  text.delete(0, 3);
  project.doc.getMap("private").set("token", "hidden secret");
  project.delete(project.create("/deleted", "deleted contents", human), human);
  return project;
}

describe("portable collaboration", () => {
  it("only includes reviewed collaboration data and named history on opt-in", async () => {
    const project = fixture();
    const snapshot = project.snapshot();
    const sourceOnly = await organizationBackup(snapshot, noBytes, signal);
    expect(
      (await readProjectArchive(sourceOnly, "copy.tar")).portableHistory,
    ).toBeUndefined();
    expect(new TextDecoder().decode(sourceOnly)).not.toContain("Check this");
    const versions = [
      {
        name: "Draft",
        tree: await captureCompleteVersion(snapshot, noBytes),
        createdAt: 123,
      },
    ];
    const bytes = await organizationBackup(snapshot, noBytes, signal, {
      project,
      versions,
    });
    expect(new TextDecoder().decode(bytes)).not.toMatch(
      /hidden secret|deleted contents|anchorStart|anchorEnd/,
    );
    const imported = await readProjectArchive(bytes, "copy.tar");
    expect(imported.portableHistory?.versions).toEqual(versions);
    expect(imported.portableHistory?.collaboration?.files[0]?.spans).toEqual([
      [2, human],
      [8, agent],
      [11, human],
    ]);
    expect(project.snapshot()).toEqual(snapshot);
    project.destroy();
  });

  it("reopens the persisted draft with authors, replies, dates, status, live ranges and orphans even without named versions", async () => {
    const project = fixture();
    const bytes = await organizationBackup(
      project.snapshot(),
      noBytes,
      signal,
      { project, versions: [] },
    );
    const imported = await readProjectArchive(bytes, "copy.tar");
    const reopened = new CollabProject();
    await persistReviewedProject(
      "a",
      {
        kind: "import",
        files: imported.files,
        mainPath: imported.mainPath!,
        demoHistory: false,
        portableHistory: imported.portableHistory!,
      },
      [],
      new PersistentBlobStore(new InMemoryBlobBackend()),
      (_name, doc) => ({
        whenSynced: Promise.resolve(),
        flush: async () => reopened.applyUpdate(Y.encodeStateAsUpdate(doc)),
        destroy() {},
      }),
    );
    expect(captureCollaboration(reopened, reopened.snapshot())).toEqual(
      captureCollaboration(project, project.snapshot()),
    );
    const threads = getThreads(reopened);
    const resolved = threads.find((thread) => thread.status === "resolved")!;
    expect(resolveThreadRange(reopened, resolved)).toEqual({ from: 3, to: 8 });
    expect(resolved.messages[1]).toMatchObject({
      body: "Done @Rosa",
      mentions: ["Rosa"],
      author: agent,
    });
    const orphan = threads.find((thread) => thread.status === "open")!;
    reopened.fileText(orphan.fileId)!.insert(0, "new");
    expect(resolveThreadRange(reopened, orphan)).toBeNull();
    project.destroy();
    reopened.destroy();
  });

  it("rejects threads on deleted files instead of dropping them or exposing the file", async () => {
    const project = fixture();
    project.delete(
      project.snapshot().files.find((f) => f.path === "/notes")!.fileId,
      human,
    );
    await expect(
      organizationBackup(project.snapshot(), noBytes, signal, {
        project,
        versions: [],
      }),
    ).rejects.toThrow("deleted");
    project.destroy();
  });

  it("rejects a resolved range attached to the wrong live file", async () => {
    const project = fixture();
    const other = project.create("/other.typ", "abcdefghijk", human);
    const resolved = getThreads(project).find((t) => t.status === "resolved")!;
    getComments(project).get(resolved.id)!.set("fileId", other);
    await expect(
      organizationBackup(project.snapshot(), noBytes, signal, {
        project,
        versions: [],
      }),
    ).rejects.toThrow("collaboration metadata");
    project.destroy();
  });

  it("rejects unexpected fields, incomplete spans, invalid Unicode boundaries and unbounded metadata", () => {
    const project = fixture();
    const snapshot = project.snapshot();
    const files = snapshot.files.filter((file) => !file.deleted);
    const valid = captureCollaboration(project, snapshot);
    const thread = valid.threads[0]!;
    const file = valid.files[0]!;
    for (const invalid of [
      { ...valid, yjs: "raw update" },
      { ...valid, files: [file, file] },
      { ...valid, files: [{ ...file, spans: [[8, human]] }, valid.files[1]] },
      {
        ...valid,
        files: [
          {
            ...file,
            spans: [
              [10, human],
              [11, agent],
            ],
          },
          valid.files[1],
        ],
      },
      { ...valid, threads: [{ ...thread, path: "/unknown" }] },
      {
        ...valid,
        threads: [
          { ...thread, createdBy: { ...agent, credential: "sensitive" } },
        ],
      },
      { ...valid, threads: [{ ...thread, range: { from: 0, to: 100000 } }] },
      { ...valid, threads: [{ ...thread, createdAt: -1 }] },
      { ...valid, threads: [{ ...thread, messages: [] }] },
      {
        ...valid,
        threads: [
          {
            ...thread,
            messages: [{ ...thread.messages[0], body: "x".repeat(16385) }],
          },
        ],
      },
      { ...valid, threads: Array(1001).fill(thread) },
    ])
      expect(() => validateCollaboration(invalid, files)).toThrow(
        "collaboration metadata",
      );
    project.destroy();
  });
});
