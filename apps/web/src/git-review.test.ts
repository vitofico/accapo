import { describe, expect, it, vi } from "vitest";
import { reviewImport, reviewPush } from "./git-review.js";
const chapter = { path: "chapter.typ", text: "Original" };
const remote = [{ path: "chapter.typ", text: "Fetched" }];
const base = [chapter, { path: ".galley/project.json", text: "v1" }];

describe("Git review", () => {
  it("refreshes the exact live tree and requires another approval after collaborative edits", () => {
    let files = base;
    const apply = vi.fn();
    const first = reviewImport(() => ({ ok: true, files }), remote, apply);
    files = [
      { ...chapter, text: "Typed while reviewing" },
      { path: "new.typ", text: "Another tab" },
    ];
    if (!first.ok) throw Error(first.error);
    const refresh = first.accept();
    expect(apply).not.toHaveBeenCalled();
    if (!refresh?.ok) throw Error("missing second approval");
    expect(refresh.refreshed).toBe(true);
    expect(refresh.comparison.summary).toMatchObject({
      modified: 1,
      removed: 1,
    });
    refresh.accept();
    expect(apply).toHaveBeenCalledOnce();
  });
  it("blocks on missing materialization both before and during review", () => {
    const apply = vi.fn();
    const failure = { ok: false, reason: "missing" } as const;
    expect(reviewImport(() => failure, remote, apply)).toEqual({
      ok: false,
      error: "missing",
    });
    let readable = true;
    const first = reviewImport(
      () => (readable ? { ok: true, files: base } : failure),
      remote,
      apply,
    );
    readable = false;
    expect(first.ok && first.accept()).toEqual({ ok: false, error: "missing" });
    expect(apply).not.toHaveBeenCalled();
  });
  it("shows metadata and deletions before publishing exactly the reviewed commit once", async () => {
    const publish = vi.fn().mockResolvedValue({ ok: true });
    const plan = await reviewPush(
      () => ({ ok: true, files: base }),
      async (onTip) => {
        onTip("parent");
        return {
          ok: true,
          candidate: [...remote, { path: "README", text: "keep" }],
        };
      },
      publish,
    );
    if (!plan.ok) throw Error(plan.error);
    expect(plan.comparison.summary).toEqual({
      added: 1,
      removed: 1,
      modified: 1,
      unchanged: 0,
    });
    expect(publish).not.toHaveBeenCalled();
    await plan.publish();
    expect(publish).toHaveBeenCalledWith(base, "parent");
    expect((await plan.publish()).ok).toBe(false);
    expect(publish).toHaveBeenCalledOnce();
  });
  it("stops a push even if only metadata changed", async () => {
    let files = base;
    const publish = vi.fn();
    const plan = await reviewPush(
      () => ({ ok: true, files }),
      async () => ({ ok: true, hasCandidate: false }),
      publish,
    );
    files = [chapter];
    expect(plan.ok && (await plan.publish()).ok).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
});
