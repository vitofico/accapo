import { describe, expect, it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import {
  firstChangePassages,
  indexProofText,
  locateProofPassage,
} from "./proposal-change-location.js";

const input = (text: string): ProjectInput => ({
  kind: "project",
  main: "/main.typ",
  files: [{ path: "/main.typ", text }],
});
const proof = (...pages: string[][]) =>
  indexProofText(
    pages.flatMap((lines, page) =>
      lines.map((text, row) => ({
        text,
        page,
        rect: { x: 20, y: page * 800 + 20 * row, width: 80, height: 12 },
      })),
    ),
  );

describe("change-first proof navigation", () => {
  it("opens an appended page even when the heading is duplicated in its table of contents", () => {
    const base = "Prior paragraph.";
    const next = base + "\n\n= Demo Section\nNew body text.";
    const change = firstChangePassages(base, next);
    const old = proof([base]);
    const proposed = proof(
      ["Demo Section", base],
      ["Demo Section", "New body text."],
    );
    expect(
      locateProofPassage(
        change.proposed,
        change.current,
        proposed,
        old,
        input(next),
      )?.page,
    ).toBe(1);
    expect(
      locateProofPassage(
        change.current,
        change.proposed,
        old,
        proposed,
        input(base),
      )?.text,
    ).toBe(base);
    expect(change.current.line).toBe(1);
  });

  it("locates the changed word in each independently wrapped and paginated version", () => {
    const base = "Those observers measured distance.";
    const next = "Those observers measured time.";
    const change = firstChangePassages(base, next);
    const old = proof(["Those observers"], ["measured", "distance."]);
    const proposed = proof(["Those observers", "measured time."]);
    expect(
      locateProofPassage(
        change.current,
        change.proposed,
        old,
        proposed,
        input(base),
      )?.text,
    ).toBe("distance.");
    expect(
      locateProofPassage(
        change.proposed,
        change.current,
        proposed,
        old,
        input(next),
      )?.text,
    ).toBe("measured time.");
  });

  it("keeps a deletion tied to the removed passage and its surviving context", () => {
    const base = "Opening.\nDeleted sentence.\nFollowing paragraph.";
    const next = "Opening.\nFollowing paragraph.";
    const change = firstChangePassages(base, next);
    const old = proof(
      ["Opening."],
      ["Deleted sentence.", "Following paragraph."],
    );
    const proposed = proof(["Opening.", "Following paragraph."]);
    expect(
      locateProofPassage(
        change.current,
        change.proposed,
        old,
        proposed,
        input(base),
      )?.page,
    ).toBe(1);
    expect(
      locateProofPassage(
        change.proposed,
        change.current,
        proposed,
        old,
        input(next),
      )?.text,
    ).toBe("Following paragraph.");
    expect(change.proposed.line).toBe(2);
  });

  it("returns the exact source location for ambiguous, unrendered and missing proofs", () => {
    const base = "Intro.\nOld sentence.\nEnd.";
    const next = "Intro.\nSame sentence.\nEnd.";
    const change = firstChangePassages(base, next);
    const source = input(next);
    const single = proof(["Same sentence."]);
    const none = proof([]);
    expect(change.proposed.line).toBe(2);
    expect(
      locateProofPassage(
        change.proposed,
        change.current,
        proof(["Same sentence.", "Same sentence."]),
        none,
        source,
      ),
    ).toBeUndefined();
    expect(
      locateProofPassage(
        change.proposed,
        change.current,
        single,
        single,
        source,
      ),
    ).toBeUndefined();
    expect(
      locateProofPassage(
        change.proposed,
        change.current,
        single,
        undefined,
        source,
      ),
    ).toBeUndefined();
    expect(
      locateProofPassage(change.proposed, change.current, none, none, source),
    ).toBeUndefined();
    expect(
      locateProofPassage(change.proposed, change.current, single, none, {
        ...source,
        files: [...source.files, { path: "/unused.typ", text: next }],
      }),
    ).toBeUndefined();
  });
});
