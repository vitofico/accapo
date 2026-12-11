import { describe, it, expect } from "vitest";
import { CollabProject } from "@galley/collab";
import {
  captureWorkbenchAnchor,
  resolveWorkbenchAnchor,
} from "./workbench-anchors.js";
import {
  emptyWorkbench,
  evidenceStatus,
  readWorkbench,
  responseLetter,
  reviewerCompleteness,
  reviewerQueue,
  type ReviewerItem,
} from "./document-workbench.js";
const author = { kind: "human", userId: "test" } as const;

describe("durable evidence anchors", () => {
  it("keeps identical sentences distinct and follows edits before them", () => {
    const project = new CollabProject();
    const file = project.create(
      "/main.typ",
      "First. Same claim. Middle. Same claim. End.",
      author,
    );
    const first = captureWorkbenchAnchor(project, file, 7, 18);
    const second = captureWorkbenchAnchor(project, file, 27, 38);
    project.transactFile(
      file,
      (text) => text.insert(0, "New introduction. "),
      author,
    );
    expect(resolveWorkbenchAnchor(project, first)?.from).toBe(25);
    expect(resolveWorkbenchAnchor(project, second)?.from).toBe(45);
    expect(resolveWorkbenchAnchor(project, second)?.text).toBe("Same claim.");
    project.transactFile(file, (text) => text.delete(25, 11), author);
    expect(resolveWorkbenchAnchor(project, first)).toBeNull();
    expect(resolveWorkbenchAnchor(project, second)?.text).toBe("Same claim.");
    project.destroy();
  });

  it("repairs an exported anchor only through unique quote and context after native reconstruction", () => {
    const old = new CollabProject();
    const text = "First. Same claim. Middle. Same claim. End.";
    const file = old.create("/main.typ", text, author);
    const encoded = captureWorkbenchAnchor(old, file, 27, 38);
    const fresh = new CollabProject();
    fresh.create("/main.typ", text, author);
    expect(resolveWorkbenchAnchor(fresh, encoded)).toMatchObject({
      from: 27,
      text: "Same claim.",
    });
    expect(resolveWorkbenchAnchor(fresh, "not-json")).toBeNull();
    old.destroy();
    fresh.destroy();
  });

  it("marks either endpoint stale while preserving links through source edits outside the excerpt", () => {
    const project = new CollabProject();
    const target = project.create("/main.typ", "Claim. Claim.", author);
    const source = project.create("/evidence.txt", "Evidence. Tail.", author);
    const targetAnchor = captureWorkbenchAnchor(project, target, 7, 13);
    const sourceAnchor = captureWorkbenchAnchor(project, source, 0, 9);
    const item = {
      id: "e",
      targetPath: "/main.typ",
      passage: "Claim.",
      sourcePath: "/evidence.txt",
      sourceVersion: "Evidence. Tail.",
      excerpt: "Evidence.",
      reviewed: false,
      targetAnchor,
      sourceAnchor,
    };
    const resolve = (anchor: string) => resolveWorkbenchAnchor(project, anchor);
    expect(evidenceStatus(item, project.snapshot().files, resolve)).toBe(
      "Passage selected",
    );
    project.transactFile(
      source,
      (text) => text.insert(text.length, " Outside."),
      author,
    );
    expect(evidenceStatus(item, project.snapshot().files, resolve)).toContain(
      "outside selection",
    );
    project.transactFile(source, (text) => text.delete(0, 9), author);
    expect(evidenceStatus(item, project.snapshot().files, resolve)).toContain(
      "Source passage changed",
    );
    const metadata = { ...emptyWorkbench(), evidence: [item] };
    expect(
      readWorkbench(JSON.stringify(metadata)).evidence[0]?.targetAnchor,
    ).toBe(targetAnchor);
    project.destroy();
  });
});

describe("reviewer response queue", () => {
  it("filters 100 comments by reviewer/status and exports each complete response once", () => {
    const items: ReviewerItem[] = Array.from({ length: 100 }, (_, index) => ({
      id: `review-${index}`,
      reviewer: index < 50 ? "Reviewer 1" : "Reviewer 2",
      comment: `Comment ${index}`,
      passage: "Claim",
      targetPath: "/main.typ",
      revision: "",
      response: index % 4 ? `Response ${index}` : "",
      state: index % 4 ? "addressed" : "open",
    }));
    expect(reviewerQueue(items, "Reviewer 1", "all")).toHaveLength(50);
    const result = reviewerCompleteness(items);
    expect(result.unanswered).toHaveLength(25);
    expect(result.complete).toHaveLength(75);
    const letter = responseLetter(
      reviewerCompleteness([...items, items[1]!]).complete,
    );
    expect(letter.match(/Response: Response 1\n/g)).toHaveLength(1);
    expect(letter).not.toContain("Response pending");
    expect(
      readWorkbench(JSON.stringify({ ...emptyWorkbench(), reviews: items }))
        .reviews,
    ).toHaveLength(100);
  });
});
