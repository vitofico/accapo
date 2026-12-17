import { describe, it, expect, vi } from "vitest";
import { CollabProject, createThread } from "@galley/collab";
import {
  acceptOrganization,
  captureOrganization,
  prepareOrganization,
  rehearseOrganization,
} from "./organization.js";

const author = { kind: "human", userId: "writer" } as const;
const hash = "c42522128b49193de8cd45d8f7589cd7e085e65f138640d57d4482e5f7189623";

function fixture() {
  const project = new CollabProject();
  const main = project.create("/main.typ", '#include "draft.typ"', author);
  project.setMain(main, author);
  const draft = project.create(
    "/draft.typ",
    '#image("pic.png")\n= Methods\nSome text',
    author,
  );
  const image = project.createBinary(
    "/pic.png",
    { type: "binary", hash, size: 2, mime: "image/png" },
    author,
  );
  const bytes = new Uint8Array([5, 6]);
  const input = captureOrganization(project, new Map([[hash, bytes]]));
  const plan = prepareOrganization(input, {
    moves: [
      { from: "/draft.typ", to: "/chapters/one.typ" },
      { from: "/pic.png", to: "/assets/figure.png" },
    ],
    sections: [
      { from: "/draft.typ", heading: "= Methods", to: "/chapters/methods.typ" },
    ],
  });
  return { project, main, draft, image, plan, input, bytes };
}

describe("workspace organization acceptance", () => {
  it("applies and undoes a move, edit, asset move and split together without changing file identity", async () => {
    const { project, main, draft, image, plan, input, bytes } = fixture();
    const update = vi.fn();
    project.doc.on("update", update);
    bytes.fill(0);
    expect(plan.input.binaryFiles![0]!.bytes).toEqual(new Uint8Array([5, 6]));
    const undo = await acceptOrganization(
      project,
      plan,
      () => true,
      async () => {
        expect(project.toProjectInput()?.files).toEqual(input.input.files);
        return "version";
      },
    );
    expect(update).toHaveBeenCalledTimes(1);
    expect(project.getFile(main)?.text).toBe('#include "chapters/one.typ"');
    expect(project.getFile(draft)).toMatchObject({
      path: "/chapters/one.typ",
      text: '#image("../assets/figure.png")\n#include "methods.typ"',
    });
    expect(project.snapshot().binaryFiles).toContainEqual(
      expect.objectContaining({
        fileId: image,
        path: "/assets/figure.png",
        hash,
      }),
    );
    expect(project.toProjectInput()?.files).toEqual(
      expect.arrayContaining(plan.input.files),
    );
    expect(undo.id).toBe("version");
    undo.undo(author);
    expect(update).toHaveBeenCalledTimes(2);
    expect(project.getFile(draft)?.path).toBe("/draft.typ");
    expect(project.snapshot().binaryFiles).toContainEqual(
      expect.objectContaining({ fileId: image, path: "/pic.png", hash }),
    );
    expect(project.toProjectInput()?.files).toEqual(input.input.files);
    expect(() => undo.undo(author)).toThrow(/changed/);
  });

  it("rehearses without a live update and ignores existing tombstones", async () => {
    const { project, plan, bytes } = fixture();
    project.delete(project.create("/old.typ", "Keep this", author), author);
    const draft = prepareOrganization(
      captureOrganization(project, new Map([[hash, bytes]])),
      plan.suggestion,
    );
    const update = vi.fn();
    project.doc.on("update", update);
    await rehearseOrganization(project, draft, new AbortController().signal);
    expect(update).not.toHaveBeenCalled();
    expect(project.revision()).toBe(draft.revision);
  });

  it.each(["source", "asset", "apply", "undo"] as const)(
    "blocks a damaged %s before any live update",
    async (kind) => {
      const { project, plan } = fixture();
      const update = vi.fn();
      project.doc.on("update", update);
      const edit = plan.ops.find((op) => op.kind === "edit")!;
      if (kind === "asset")
        plan.input.binaryFiles![0]!.bytes = new Uint8Array([5, 7]);
      if (kind === "source")
        plan.input.files.find((file) =>
          file.path.endsWith("methods.typ"),
        )!.text += " ";
      if (kind === "apply") edit.proposedText += " ";
      if (kind === "undo") edit.baseText += " ";
      await expect(
        rehearseOrganization(project, plan, new AbortController().signal),
      ).rejects.toThrow();
      await expect(
        acceptOrganization(
          project,
          plan,
          () => true,
          async () => "version",
        ),
      ).rejects.toThrow();
      expect(update).not.toHaveBeenCalled();
    },
  );

  it.each(["/ghost.png", "/pic.png"])(
    "rejects an extra asset at %s even when both compiler snapshots include it",
    async (path) => {
      const { project, plan } = fixture();
      const extra = { path, bytes: Uint8Array.of(5, 6) };
      plan.base.input.binaryFiles!.push(extra);
      plan.input.binaryFiles!.push(extra);
      await expect(
        rehearseOrganization(project, plan, new AbortController().signal),
      ).rejects.toThrow(/set of assets/);
      expect(project.revision()).toBe(plan.revision);
    },
  );

  it("rejects another document with the same revision", async () => {
    const { plan } = fixture();
    const { project } = fixture();
    expect(project.revision()).toBe(plan.revision);
    const checkpoint = vi.fn(async () => "version");
    await expect(
      acceptOrganization(project, plan, () => true, checkpoint),
    ).rejects.toThrow(/changed/);
    expect(checkpoint).not.toHaveBeenCalled();
  });

  it("blocks extraction that would strand a comment but allows a path-only move", async () => {
    const { project, draft, bytes, plan } = fixture();
    const ytext = project.fileText(draft)!;
    const from = ytext.toString().indexOf("Some");
    createThread(
      project,
      {
        fileId: draft,
        ytext,
        from,
        to: from + 4,
        anchorText: "Some",
        body: "Discuss",
      },
      author,
    );
    const base = captureOrganization(project, new Map([[hash, bytes]]));
    const signal = new AbortController().signal;
    await expect(
      rehearseOrganization(
        project,
        prepareOrganization(base, plan.suggestion),
        signal,
      ),
    ).rejects.toThrow(/comment/);
    await rehearseOrganization(
      project,
      prepareOrganization(base, {
        moves: [{ from: "/draft.typ", to: "/next.typ" }],
        sections: [],
      }),
      signal,
    );
    expect(project.revision()).toBe(base.revision);
  });

  it("blocks missing assets and duplicate paths", () => {
    const { project } = fixture();
    expect(() => captureOrganization(project, new Map())).toThrow(/sync/);
    project.create("/main.typ", "other", author);
    expect(() => captureOrganization(project, new Map())).toThrow(/duplicate/);
  });

  it("blocks edits before and during the checkpoint", async () => {
    const { project, plan, draft } = fixture();
    const checkpoint = vi.fn(async () => {
      project.transactFile(draft, (text) => text.insert(0, "New edit"), author);
      return "version";
    });
    await expect(
      acceptOrganization(project, plan, () => true, checkpoint),
    ).rejects.toThrow(/changed/);
    await expect(
      acceptOrganization(project, plan, () => true, checkpoint),
    ).rejects.toThrow(/changed/);
    expect(checkpoint).toHaveBeenCalledOnce();
    expect(project.getFile(draft)?.text).toMatch(/^New edit/);
    expect(project.getFile(draft)?.path).toBe("/draft.typ");
  });

  it("fails closed on lost access, cancellation or failed storage", async () => {
    const { project, plan } = fixture();
    let allowed = true;
    await expect(
      acceptOrganization(
        project,
        plan,
        () => allowed,
        async () => {
          allowed = false;
          return "version";
        },
      ),
    ).rejects.toThrow(/access/);
    await expect(
      acceptOrganization(
        project,
        plan,
        () => true,
        async () => {
          throw new Error("quota");
        },
      ),
    ).rejects.toThrow(/quota/);
    expect(project.revision()).toBe(plan.revision);
  });

  it("never undoes over later writer changes", async () => {
    const { project, plan, draft } = fixture();
    const undo = await acceptOrganization(
      project,
      plan,
      () => true,
      async () => "version",
    );
    project.rename(draft, "/later.typ", author);
    expect(() => undo.undo(author)).toThrow(/changed/);
    expect(project.getFile(draft)?.path).toBe("/later.typ");
  });
});
