import { describe, it, expect } from "vitest";
import { CollabProject, sha256Hex } from "@galley/collab";
import {
  applyCompleteVersion,
  captureCompleteVersion,
  completeVersion,
} from "./complete-version.js";
import { writeProjectInstructions } from "./instructions-write.js";
const author = { kind: "human", userId: "test" } as const;

describe("complete local versions", () => {
  it("restores an earlier image/main/file list and changes instructions only with explicit selection", async () => {
    const project = new CollabProject();
    const main = project.create("/main.typ", "old manuscript", author);
    project.setMain(main, author);
    writeProjectInstructions(project, "old instructions", author);
    const old = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(old);
    const image = project.createBinary(
      "/figure.png",
      { type: "binary", hash, size: old.length, mime: "image/png" },
      author,
    );
    const tree = await captureCompleteVersion(
      project.snapshot(),
      async (asked) => (asked === hash ? old : undefined),
      { name: "Writer", email: "writer@example.com" },
    );
    project.transactFile(
      main,
      (text) => {
        text.delete(0, text.length);
        text.insert(0, "new manuscript");
      },
      author,
    );
    project.deleteBinary(image, author);
    project.createBinary(
      "/replacement.png",
      { type: "binary", hash, size: old.length, mime: "image/png" },
      author,
    );
    project.create("/new.typ", "later file", author);
    writeProjectInstructions(project, "current instructions", author);
    applyCompleteVersion(project, tree, author);
    expect(project.getFile(main)?.text).toBe("old manuscript");
    expect(
      project
        .snapshot()
        .files.filter((file) => !file.deleted)
        .map((file) => file.path),
    ).not.toContain("/new.typ");
    expect(
      project
        .snapshot()
        .binaryFiles?.filter((file) => !file.deleted)
        .map((file) => file.path),
    ).toEqual(["/figure.png"]);
    expect(
      project
        .snapshot()
        .files.find(
          (file) => !file.deleted && file.path === "/.galley/instructions",
        )?.text,
    ).toBe("current instructions");
    applyCompleteVersion(project, tree, author, { instructions: true });
    expect(
      project
        .snapshot()
        .files.find(
          (file) => !file.deleted && file.path === "/.galley/instructions",
        )?.text,
    ).toBe("old instructions");
    expect(completeVersion(tree)?.author?.name).toBe("Writer");
    project.destroy();
  });

  it("refuses an unavailable/corrupted asset instead of labeling a text-only snapshot complete", async () => {
    const project = new CollabProject();
    const main = project.create("/main.typ", "source", author);
    project.setMain(main, author);
    const bytes = new Uint8Array([1]);
    const hash = await sha256Hex(bytes);
    project.createBinary(
      "/missing.png",
      { type: "binary", hash, size: 1, mime: "image/png" },
      author,
    );
    await expect(
      captureCompleteVersion(project.snapshot(), async () => undefined),
    ).rejects.toThrow("/missing.png");
    await expect(
      captureCompleteVersion(
        project.snapshot(),
        async () => new Uint8Array([2]),
      ),
    ).rejects.toThrow("/missing.png");
    project.destroy();
  });

  it("a full pre-restore checkpoint can undo text, asset and configuration changes exactly", async () => {
    const project = new CollabProject();
    const main = project.create("/main.typ", "first", author);
    project.setMain(main, author);
    const old = await captureCompleteVersion(
      project.snapshot(),
      async () => undefined,
    );
    project.create("/unsaved.typ", "fresh work", author);
    project.transactFile(
      main,
      (text) => text.insert(text.length, " fresh"),
      author,
    );
    writeProjectInstructions(project, "new steering", author);
    const before = await captureCompleteVersion(
      project.snapshot(),
      async () => undefined,
    );
    const input = project.toProjectInput();
    applyCompleteVersion(project, old, author, {
      instructions: true,
      workbench: true,
    });
    applyCompleteVersion(project, before, author, {
      instructions: true,
      workbench: true,
    });
    expect(project.toProjectInput()).toEqual(input);
    project.destroy();
  });
});
