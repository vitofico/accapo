import { expect, it, vi } from "vitest";
import { applyEdits } from "@galley/agent";
import {
  acceptFileProposal,
  applyAcceptedFileAsAgent,
  resolveAccept,
} from "@galley/agent-apply";
import {
  CollabProject,
  CollabDocument,
  applyAgentEdits,
  distinctAuthors,
  encodeAnchor,
  getThreads,
  getFileProposal,
  getPendingRunGroups,
  markRunClosed,
  markRunOpen,
  observePendingRuns,
  publishFileProposal,
  publishProposal,
  resolveFileProposal,
  reviewWindow,
  type FileProposalInput,
} from "@galley/collab";
import {
  buildProjectToolsSeam,
  visibleAgentFiles,
} from "./agent-project-tools.js";
import { submitComment, projectThreadRange } from "./comment-destination.js";
import { applyRunAccepts } from "./run-accept-all.js";
import { checkMailboxReview } from "./mailbox-review.js";
import { handleMenuKey } from "./components/menu-nav.js";

const author = { kind: "human", userId: "writer" } as const;
const agent = { kind: "agent", runId: "run" } as const;
const proposal = {
  request: "Edit",
  filePath: "/main.typ",
  baseText: "begin",
  proposedText: "end",
  blocks: [{ search: "begin", replace: "end" }],
};
const draft: FileProposalInput = {
  runId: "run",
  request: "Split introduction",
  ops: [
    {
      kind: "edit",
      path: "/main.typ",
      baseText: "begin",
      proposedText: "end",
      blocks: proposal.blocks,
    },
    {
      kind: "create",
      path: "/intro.typ",
      baseText: "",
      proposedText: "intro",
      blocks: [],
    },
  ],
};
function seed() {
  const project = new CollabProject();
  project.seedIfPristine(
    [{ path: "/main.typ", text: "begin" }],
    "/main.typ",
    author,
  );
  return project;
}
function reload(project: CollabProject) {
  const next = new CollabProject();
  next.applyUpdate(project.encodeState());
  return next;
}
it.each(["accept", "reject"])(
  "keeps local project review available through reload and %s",
  async (decision) => {
    const project = seed();
    const refresh = vi.fn();
    const stop = observePendingRuns(project, refresh);
    const id = await publishFileProposal(project, draft, agent);
    expect(refresh).toHaveBeenCalledOnce();
    stop();
    const copy = reload(project);
    expect(copy.toProjectInput()!.files).toEqual([
      { path: "/main.typ", text: "begin" },
    ]);
    expect(getPendingRunGroups(copy).totalGroups).toBe(1);
    if (decision === "accept") {
      expect(
        await acceptFileProposal(getFileProposal(copy, id)!, {
          project: copy,
          blobStore: null,
          canMutate: () => true,
        }),
      ).toEqual({ applied: true });
      expect(
        copy
          .toProjectInput()!
          .files.map((f) => f.text)
          .sort(),
      ).toEqual(["end", "intro"]);
    } else {
      resolveFileProposal(copy, id, "rejected", author);
      expect(copy.toProjectInput()!.files).toEqual([
        { path: "/main.typ", text: "begin" },
      ]);
    }
    expect(getPendingRunGroups(copy).totalGroups).toBe(0);
    copy.destroy();
    project.destroy();
  },
);
it("observes remote idle-close and reopen without a proposal change", async () => {
  const peer = seed();
  markRunOpen(peer, "run", 10);
  await publishFileProposal(peer, draft, agent);
  await publishProposal(peer, { ...proposal, runId: "run" }, agent);
  const project = reload(peer);
  const seen: boolean[] = [];
  const stop = observePendingRuns(project, () =>
    seen.push(getPendingRunGroups(project).groups[0]!.streaming),
  );
  markRunClosed(peer, "run", 11);
  project.applyUpdate(peer.encodeState());
  markRunOpen(peer, "run", 12);
  project.applyUpdate(peer.encodeState());
  stop();
  markRunClosed(project, "run", 13);
  expect(seen).toEqual([false, true]);
  peer.destroy();
  project.destroy();
});
it("orders mixed runs across unequal mailbox counters in scratch and manual acceptance", async () => {
  const p = seed();
  for (let i = 0; i < 8; i++) await publishProposal(p, proposal, agent);
  const now = vi.spyOn(Date, "now").mockReturnValue(50);
  try {
    const a = await publishProposal(
      p,
      { ...proposal, runId: "mixed", runOrdinal: 0 },
      agent,
    );
    const b = await publishFileProposal(
      p,
      {
        runId: "mixed",
        runOrdinal: 1,
        request: "Continue",
        ops: [
          {
            kind: "edit",
            path: "/main.typ",
            baseText: "end",
            proposedText: "finish",
            blocks: [{ search: "end", replace: "finish" }],
          },
        ],
      },
      agent,
    );
    const records = getPendingRunGroups(p).groups.find(
      (g) => g.runId === "mixed",
    )!.records;
    expect(records.map((r) => r.id)).toEqual([a, b]);
    const reversed = [...records].reverse();
    let scratch = "";
    const result = await checkMailboxReview(
      p.encodeState(),
      reversed,
      async () => undefined,
      async (input) => {
        scratch = input.files[0]!.text;
        return { ok: true, diagnostics: [], pageCount: 1, durationMs: 0 };
      },
    );
    expect(result.status).toBe("checked");
    expect(scratch).toBe("finish");
    expect((await applyRunAccepts(reversed, () => true)).applied).toEqual([
      a,
      b,
    ]);
    expect((await applyRunAccepts(reversed, () => false)).remaining).toEqual([
      a,
      b,
    ]);
  } finally {
    now.mockRestore();
    p.destroy();
  }
});
it("exposes older run and record windows without resolving any proposal", async () => {
  const p = seed();
  const first = await publishProposal(p, { ...proposal, runId: "big" }, agent);
  for (let i = 0; i < 200; i++)
    await publishProposal(p, { ...proposal, runId: "big" }, agent);
  for (let i = 0; i < 50; i++)
    await publishProposal(p, { ...proposal, runId: "small-" + i }, agent);
  const copy = reload(p);
  expect(getPendingRunGroups(copy).totalGroups).toBe(51);
  const group = getPendingRunGroups(copy, 1).groups[0]!;
  expect(group.records).toHaveLength(200);
  expect(group.overflow).toBe(1);
  const older = getPendingRunGroups(copy, 1, new Map([["big", 1]])).groups[0]!;
  expect(older.records[0]!.id).toBe(first);
  expect(older.overflow).toBe(200);
  expect(reviewWindow(6, 5, 1)).toMatchObject({ start: 0, end: 1 });
  expect(getPendingRunGroups(copy).totalGroups).toBe(51);
  p.destroy();
  copy.destroy();
});
it("keeps comment anchors, deleted destinations and agent file visibility bound to file identity", () => {
  const project = seed();
  const id = project.create("/notes.typ", "word", author);
  project.create("/.galley/instructions", "private", author);
  const text = project.fileText(id)!;
  const draft = {
    fileId: id,
    selection: {
      from: 0,
      to: 4,
      text: "word",
      anchorStart: encodeAnchor(text, 0),
      anchorEnd: encodeAnchor(text, 4),
    },
  };
  const frozen = buildProjectToolsSeam(() => visibleAgentFiles(project))
    .snapshot!();
  project.rename(id, "/moved.typ", author);
  expect(submitComment(project, draft, "note", author, false)).toBe(false);
  expect(submitComment(project, draft, "note", author, true)).toBe(true);
  const thread = getThreads(project)[0]!;
  expect(thread.fileId).toBe(id);
  const peer = reload(project);
  peer.delete(id, author);
  project.applyUpdate(peer.encodeState());
  expect(visibleAgentFiles(project).map((f) => f.path)).toEqual(["/main.typ"]);
  expect(projectThreadRange(project, thread)).toBeNull();
  expect(submitComment(project, draft, "do not redirect", author, true)).toBe(
    false,
  );
  expect(getThreads(project)).toHaveLength(1);
  project.restore(id, author);
  expect(projectThreadRange(project, thread)).toEqual({ from: 0, to: 4 });
  project.transactFile(id, (t) => t.insert(0, "new "), author);
  expect(visibleAgentFiles(project).find((f) => f.fileId === id)?.text).toBe(
    "new word",
  );
  expect(frozen.readFile("/notes.typ")).toBe("word");
  project.destroy();
  peer.destroy();
});
it("retains two distinct run identities after replication", () => {
  const p = seed();
  const id = p.mainFileId()!;
  applyAcceptedFileAsAgent(p, id, "begin one", "manual-id");
  applyAcceptedFileAsAgent(p, id, "begin one two", "auto-id");
  const replica = reload(p);
  expect(
    distinctAuthors(replica)
      .filter((a) => a.kind === "agent")
      .map((a) => a.runId)
      .sort(),
  ).toEqual(["auto-id", "manual-id"]);
  p.destroy();
  replica.destroy();
});
it.each([
  ["..", "..."],
  ["aba", "ababa"],
])(
  "rejects overlapping starts of %s through every replay path",
  (search, live) => {
    const blocks = [{ search, replace: "done" }];
    expect(applyEdits(live, blocks)).toMatchObject({
      ok: false,
      source: live,
      failures: [{ reason: "multiple_matches", matchCount: 2 }],
    });
    for (const batches of [undefined, [blocks]])
      expect(resolveAccept(live, search, "done", blocks, batches).applied).toBe(
        false,
      );
    const doc = new CollabDocument(live);
    expect(applyAgentEdits(doc, blocks, agent).ok).toBe(false);
    expect(doc.getSource()).toBe(live);
    expect(applyEdits(live, [{ search: live, replace: "done" }]).ok).toBe(true);
  },
);
it("treats a CRLF as a single newline in raw-coordinate replay", () => {
  const doc = new CollabDocument("x\r\ny");
  expect(
    applyAgentEdits(doc, [{ search: "\n\n", replace: "!" }], agent).ok,
  ).toBe(false);
  expect(applyAgentEdits(doc, [{ search: "\n", replace: "!" }], agent).ok).toBe(
    true,
  );
  expect(doc.getSource()).toBe("x!y");
});
it("wraps over disabled items and lets Tab move focus", () => {
  const close = vi.fn();
  const preventDefault = vi.fn();
  let active = 0;
  const move = (key: string) =>
    handleMenuKey(
      { key, preventDefault },
      [{}, { disabled: true }, {}],
      (fn) => {
        active = fn(active);
      },
      close,
    );
  move("ArrowDown");
  expect(active).toBe(2);
  move("ArrowDown");
  expect(active).toBe(0);
  move("End");
  expect(active).toBe(2);
  move("Home");
  expect(active).toBe(0);
  move("ArrowUp");
  expect(active).toBe(2);
  move("Tab");
  expect(close).toHaveBeenCalledWith("outside");
  expect(preventDefault).toHaveBeenCalledTimes(5);
});
