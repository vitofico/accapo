import { afterEach, expect, it, vi } from "vitest";
import { CollabProject } from "@galley/collab";
import * as Y from "yjs";
import {
  readSavedProjectSnapshot,
  readSavedProjectText,
} from "./saved-project-text.js";
import {
  materializeProjectForPush,
  materializeProjectTreeFromIdb,
} from "./git-sync-ops.js";
import { createSemanticProjectSearch } from "./semantic-project-search.js";
import { localProjectDbName } from "./project-db-name.js";

/** Real Yjs update bytes; only the browser's read-only request delivery is faked. */
function savedFactory(projectId: string, updates: unknown[]) {
  const modes: IDBTransactionMode[] = [];
  const close = vi.fn();
  const abort = vi.fn();
  const factory = {
    open(name: string) {
      const missing = name !== localProjectDbName(projectId);
      const request = {
        result: {
          objectStoreNames: {
            contains: (store: string) => store === "updates",
          },
          close,
          transaction(_store: string, mode: IDBTransactionMode) {
            modes.push(mode);
            return {
              objectStore: () => ({
                getAll: () => {
                  const read = {
                    result: updates,
                    onsuccess: null as (() => void) | null,
                  };
                  queueMicrotask(() => read.onsuccess?.());
                  return read;
                },
              }),
            };
          },
        },
        error: new Error("open aborted"),
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        transaction: {
          abort: () => {
            abort();
            queueMicrotask(() => request.onerror?.());
          },
        },
      };
      queueMicrotask(() => {
        if (missing) request.onupgradeneeded?.();
        else request.onsuccess?.();
      });
      return request;
    },
  } as unknown as IDBFactory;
  return { factory, modes, close, abort };
}
afterEach(() => vi.unstubAllGlobals());

it("searches the real saved manuscript alongside an image while Git still refuses binary export", async () => {
  const author = { kind: "human", userId: "owner" } as const;
  const project = new CollabProject();
  const main = project.create(
    "/main.typ",
    "The whale appears in this illustrated manuscript.",
    author,
  );
  project.setMain(main, author);
  project.create("/notes.md", "A saved caption about the ocean.", author);
  project.create(
    "/.galley/instructions.typ",
    "INTERNAL_AGENT_SETTINGS",
    author,
  );
  project.create("/.private/notes.typ", "HIDDEN_PRIVATE_TEXT", author);
  const discarded = project.create("/discarded.typ", "DELETED_TEXT", author);
  project.delete(discarded, author);
  project.createBinary(
    "/figure.png",
    { type: "binary", hash: "a".repeat(64), size: 128, mime: "image/png" },
    author,
  );
  // Binary pointers must never become text, even with a document extension.
  project.createBinary(
    "/asset.typ",
    { type: "binary", hash: "b".repeat(64), size: 64, mime: "image/png" },
    author,
  );
  const storage = savedFactory("illustrated", [
    Y.encodeStateAsUpdate(project.doc),
  ]);
  vi.stubGlobal("indexedDB", storage.factory);
  try {
    expect(await readSavedProjectText("illustrated")).toEqual([
      {
        path: "main.typ",
        text: "The whale appears in this illustrated manuscript.",
      },
      { path: "notes.md", text: "A saved caption about the ocean." },
    ]);
    expect(materializeProjectForPush(project)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("text only"),
    });
    expect(await materializeProjectTreeFromIdb("illustrated")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("text only"),
    });
    const inputs: { input: string[]; purpose: string }[] = [];
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as (typeof inputs)[number];
      inputs.push(body);
      return Response.json({
        model: "local-test",
        revision: "1",
        embeddings: body.input.map(() => [1, 0]),
      });
    });
    // Use the production saved-state reader, not the injected text-only seam.
    const engine = createSemanticProjectSearch("owner", undefined, request);
    const result = await engine.search(
      "illustrated ocean",
      [{ id: "illustrated", name: "Illustrated paper", ownerId: "owner" }],
      new AbortController().signal,
    );
    expect(result).toMatchObject({ searchedProjects: 1, incomplete: false });
    expect(result.passages.map((p) => p.path)).toEqual([
      "main.typ",
      "notes.md",
    ]);
    expect(inputs).toEqual([
      { input: ["illustrated ocean"], purpose: "query" },
      {
        input: [
          "The whale appears in this illustrated manuscript.",
          "A saved caption about the ocean.",
        ],
        purpose: "document",
      },
    ]);
    expect(storage.modes.every((mode) => mode === "readonly")).toBe(true);
    expect(storage.close).toHaveBeenCalledTimes(3);
    expect(storage.abort).not.toHaveBeenCalled();
  } finally {
    project.destroy();
  }
});

it("aborts an absent database's creation instead of leaving an empty draft store", async () => {
  const storage = savedFactory("existing", []);
  expect(
    await readSavedProjectSnapshot("absent", storage.factory),
  ).toMatchObject({
    ok: false,
    reason: expect.stringContaining("no locally saved copy"),
  });
  expect(storage.abort).toHaveBeenCalledOnce();
  expect(storage.modes).toEqual([]);
});

it("closes the saved handle and reports unreadable data rather than indexing a partial document", async () => {
  const storage = savedFactory("corrupt", ["not a CRDT update"]);
  expect(
    await readSavedProjectSnapshot("corrupt", storage.factory),
  ).toMatchObject({
    ok: false,
    reason: expect.stringContaining("invalid saved CRDT update"),
  });
  expect(storage.close).toHaveBeenCalledOnce();
});
