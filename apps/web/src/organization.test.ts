import { restoreAuthorshipBatch } from "./organization-authorship.js";
import { describe, it, expect, vi } from "vitest";
import {
  CollabProject,
  createThread,
  getThread,
  getComments,
  resolveThreadRange,
  registerAuthor,
  textAttributedRanges,
  setThreadStatus,
  addMessage,
} from "@galley/collab";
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

  it("moves a discussion to the exact section and restores it on Undo across peers", async () => {
    const { project, draft, bytes, plan } = fixture();
    const ytext = project.fileText(draft)!;
    const from = ytext.toString().indexOf("Some");
    const id = createThread(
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
    registerAuthor(project, author);
    const reviewer = { kind: "human", userId: "peer", name: "Rae" } as const;
    const peer = new CollabProject();
    peer.applyUpdate(project.encodeState());
    registerAuthor(peer, reviewer);
    peer.transactFile(
      draft,
      (text) => text.insert(text.length, " ✅"),
      reviewer,
    );
    addMessage(peer, id, "Reply", reviewer);
    setThreadStatus(peer, id, "resolved", reviewer);
    project.applyUpdate(peer.encodeState());
    const base = captureOrganization(project, new Map([[hash, bytes]]));
    const suggestion = prepareOrganization(base, plan.suggestion);
    const original = getThread(project, id)!;
    const updates: Uint8Array[] = [];
    project.doc.on("update", (update: Uint8Array) => updates.push(update));
    await rehearseOrganization(
      project,
      suggestion,
      new AbortController().signal,
    );
    expect(updates).toHaveLength(0);
    const undo = await acceptOrganization(
      project,
      suggestion,
      () => true,
      async () => "history",
    );
    expect(updates).toHaveLength(1);
    peer.applyUpdate(updates[0]!);
    function checkThread(doc: CollabProject, path: string) {
      const thread = getThread(doc, id)!;
      const file = doc.getFile(thread.fileId)!;
      expect(file.path).toBe(path);
      expect(thread).toMatchObject({
        status: "resolved",
        messages: original.messages,
        createdBy: author,
        createdAt: original.createdAt,
      });
      const start = file.text.indexOf("Some");
      expect(resolveThreadRange(doc, thread)).toEqual({
        from: start,
        to: start + 4,
      });
      const ranges = textAttributedRanges(doc, doc.fileText(thread.fileId)!);
      expect(
        ranges.find((range) => range.from <= start && range.to > start)?.author,
      ).toEqual(author);
      expect(ranges.at(-1)?.author).toEqual(reviewer);
    }
    for (const doc of [project, peer]) {
      checkThread(doc, "/chapters/methods.typ");
      expect(
        textAttributedRanges(doc, doc.fileText(draft)!).at(-1)?.author,
      ).toEqual({ kind: "agent", runId: "organize-history" });
    }
    undo.undo(author);
    expect(updates).toHaveLength(2);
    peer.applyUpdate(updates[1]!);
    for (const doc of [project, peer]) {
      checkThread(doc, "/draft.typ");
      expect(doc.toProjectInput()!.files).toEqual(base.input.files);
      expect(
        textAttributedRanges(doc, doc.fileText(draft)!).every(
          (range) => range.author?.kind === "human",
        ),
      ).toBe(true);
    }
    peer.destroy();
  });

  it("blocks comment anchors from a different file even at plausible offsets", async () => {
    const { project, draft, main, bytes, plan } = fixture();
    const id = createThread(
      project,
      {
        fileId: main,
        ytext: project.fileText(main)!,
        from: 0,
        to: 2,
        anchorText: "#i",
        body: "Wrong file",
      },
      author,
    );
    getComments(project).get(id)!.set("fileId", draft);
    const base = captureOrganization(project, new Map([[hash, bytes]]));
    const changes = prepareOrganization(base, plan.suggestion);
    await expect(
      rehearseOrganization(project, changes, new AbortController().signal),
    ).rejects.toThrow(/different file/);
    expect(project.revision()).toBe(base.revision);
  });

  it("refuses a selection spanning two destinations without publishing changes", async () => {
    const { project, draft, bytes, plan } = fixture();
    const text = project.fileText(draft)!;
    const from = text.toString().indexOf(")"),
      to = text.length;
    createThread(
      project,
      {
        fileId: draft,
        ytext: text,
        from,
        to,
        anchorText: text.toString().slice(from),
        body: "Discussion",
      },
      author,
    );
    const base = captureOrganization(project, new Map([[hash, bytes]]));
    const changes = prepareOrganization(base, plan.suggestion);
    await expect(
      rehearseOrganization(project, changes, new AbortController().signal),
    ).rejects.toThrow(/comment.*boundary/);
    expect(project.revision()).toBe(base.revision);
  });

  it("keeps the right occurrence of repeated text and the original author of retained spans", async () => {
    const project = new CollabProject();
    registerAuthor(project, author);
    const source = "= One\nRepeat\n= Two\nRepeat\n= Three\nRepeat";
    const fileId = project.create("/main.typ", source, author);
    const text = project.fileText(fileId)!;
    const from = source.indexOf("Repeat", source.indexOf("= Two"));
    const id = createThread(
      project,
      {
        fileId,
        ytext: text,
        from,
        to: from + 6,
        anchorText: "Repeat",
        body: "Two",
      },
      author,
    );
    const plan = prepareOrganization(captureOrganization(project, new Map()), {
      moves: [],
      sections: [
        { from: "/main.typ", heading: "= One", to: "/a.typ" },
        { from: "/main.typ", heading: "= Three", to: "/c.typ" },
      ],
    });
    const undo = await acceptOrganization(
      project,
      plan,
      () => true,
      async () => "version",
    );
    const start = text.toString().indexOf("Repeat");
    expect(resolveThreadRange(project, getThread(project, id)!)).toEqual({
      from: start,
      to: start + 6,
    });
    expect(
      textAttributedRanges(project, text).find(
        (s) => s.from <= start && s.to > start,
      )?.clientID,
    ).toBe(project.doc.clientID);
    undo.undo(author);
    expect(text.toString()).toBe(source);
    expect(resolveThreadRange(project, getThread(project, id)!)).toEqual({
      from,
      to: from + 6,
    });
  });

  it("restores adjacent alternating contributors from one snapshot and supports cancellation", async () => {
    const project = new CollabProject();
    const text = Array.from({ length: 96 }, (_, i) =>
      String.fromCodePoint(0x410 + i),
    ).join("");
    const id = project.create("/main.typ", text, author);
    const roles = Array.from(
      { length: 24 },
      (_, i) => ({ kind: "agent", runId: String(i) }) as const,
    );
    const ranges = Array.from(text, (_, i) => ({
      from: i,
      to: i + 1,
      author: roles[i % roles.length],
    }));
    const files = new Map([[id, ranges]]);
    const scratch = new CollabProject();
    scratch.applyUpdate(project.encodeState());
    let calls = 0;
    await expect(
      restoreAuthorshipBatch(scratch, files, () => {
        if (++calls === 3) throw new Error("cancel");
      }),
    ).rejects.toThrow("cancel");
    scratch.destroy();
    const encoded = vi.spyOn(project, "encodeState");
    await restoreAuthorshipBatch(project, files);
    expect(encoded).toHaveBeenCalledOnce();
    expect(project.getFile(id)?.text).toBe(text);
    expect(
      textAttributedRanges(project, project.fileText(id)!).map((r) => r.author),
    ).toEqual(ranges.map((r) => r.author));
    project.destroy();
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
