import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import { CollabProject, registerAuthor, textAttributedRanges } from "@galley/collab";
import type { Author } from "@galley/shared";
import { applyMinimalDiff } from "./apply-minimal-diff.js";
import { applyAcceptedFileAsAgent } from "./apply-accepted-files.js";

const HUMAN: Author = { kind: "human", userId: "alice" };

function apply(current: string, target: string): { result: string; inserted: string[] } {
  const doc = new Y.Doc();
  const text = doc.getText("t");
  text.insert(0, current);
  const inserted: string[] = [];
  text.observe((event) => {
    for (const op of event.delta) if (typeof op.insert === "string") inserted.push(op.insert);
  });
  doc.transact(() => applyMinimalDiff(text, target));
  // A cut surrogate pair only shows after encoding.
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  expect(copy.getText("t").toString()).toBe(target);
  return { result: text.toString(), inserted };
}

describe("applyMinimalDiff", () => {
  it.each([
    // The same first half, the same second half, and an emoji beside an insertion.
    ["Mood \u{1F600} today", "Mood \u{1F601} today"],
    ["Mood \u{1F600} today", "Mood \u{1FA00} today"],
    ["\u{1F600}", "\u{1F600}\u{1F601}"],
    ["a\n\u{1F600}\nb\n", "c\n\u{1F601}\nd\n"],
  ])("keeps the emoji whole in %j to %j", (current, target) => {
    expect(apply(current, target).result).toBe(target);
  });

  it("changes only the edited words of distant lines", () => {
    const middle = "An untouched line.\n".repeat(20);
    const { inserted } = apply(`= Old title\n${middle}Last word\n`, `= New title\n${middle}Last line\n`);
    expect(inserted).toEqual(["New", "line"]);
  });

  it("reaches the target for any mix of edited, moved, added and removed lines", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const text = () =>
      Array.from({ length: next(8) }, () => ["", "a", "b", "ab", "\u{1F600}", "\u{1F601}"][next(6)])
        .join("\n") + (next(2) ? "\n" : "");
    for (let i = 0; i < 2000; i++) {
      const current = text();
      const target = text();
      const doc = new Y.Doc();
      doc.getText("t").insert(0, current);
      doc.transact(() => applyMinimalDiff(doc.getText("t"), target));
      expect(doc.getText("t").toString()).toBe(target);
    }
  });

  it("still applies a change too large to compare line by line", () => {
    const lines = (word: string) => Array.from({ length: 2100 }, (_, i) => `${word} ${i}\n`).join("");
    const target = lines("new");
    expect(apply(lines("old"), target).inserted).toHaveLength(1);
  });
});

describe("an accepted edit in two places", () => {
  it("credits the agent only with its words and keeps a concurrent edit in place", () => {
    const middle = "Paragraph one.\n\nParagraph two.\n";
    const project = new CollabProject(new Y.Doc());
    registerAuthor(project, HUMAN);
    const id = project.create("/main.typ", `= Old\n${middle}End x\n`, HUMAN);
    // A collaborator typing in the untouched middle at the same moment.
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(project.doc));
    const peerProject = new CollabProject(peer);
    peerProject.transactFile(id, (t) => t.insert("= Old\nParagraph one".length, " and a half"), HUMAN);

    applyAcceptedFileAsAgent(project, id, `= New\n${middle}End y\n`, "run-1");
    const text = project.fileText(id)!;
    const agent = textAttributedRanges(project, text)
      .filter((range) => range.author?.kind === "agent")
      .map((range) => text.toString().slice(range.from, range.to));
    expect(agent).toEqual(["New", "y"]);

    project.applyUpdate(Y.encodeStateAsUpdate(peer));
    expect(text.toString()).toBe("= New\nParagraph one and a half.\n\nParagraph two.\nEnd y\n");
  });
});
