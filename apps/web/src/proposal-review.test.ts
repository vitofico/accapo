import { describe, expect, it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import {
  planProposalReview,
  reviewedProposalSource,
  type ProposalProject,
  type ProposalRun,
} from "./proposal-review.js";

const run: ProposalRun = {
  baseSource: "= Before",
  finalSource: "= After",
  blocks: [{ search: "= Before", replace: "= After" }],
};

function reviewProject(text = run.baseSource): ProposalProject {
  const input: ProjectInput = {
    kind: "project",
    main: "/main.typ",
    files: [
      { path: "/main.typ", text: '#include "/intro.typ"' },
      { path: "/intro.typ", text },
    ],
    binaryFiles: [{ path: "/figure.png", bytes: new Uint8Array([1, 2, 3]) }],
  };
  return { fileId: "intro-id", path: "/intro.typ", key: text, input };
}

describe("dedicated proposal review", () => {
  it("keeps Current intact and renders the conflict-resolved edit as Proposed", () => {
    const current = reviewProject("= Before\nA concurrent paragraph.");
    const plan = planProposalReview(current, run);

    expect(plan.base).toBe("= Before\nA concurrent paragraph.");
    expect(plan.next).toBe("= After\nA concurrent paragraph.");
    expect(current.input.files[1]?.text).toBe(plan.base);
    expect(plan.proposedInput?.files[0]).toEqual(current.input.files[0]);
    expect(plan.proposedInput?.binaryFiles).toBe(current.input.binaryFiles);
    expect(plan.proposedInput?.main).toBe(current.input.main);
    expect(plan.proposedInput?.files[1]?.text).toBe(plan.next);
    expect(reviewedProposalSource(plan, current, run)).toBe(plan.next);
  });

  it("leaves a conflicting proposal readable but disallows applying it", () => {
    const current = reviewProject("= Different");
    const plan = planProposalReview(current, run);

    expect(plan).toMatchObject({
      proposedInput: null,
      base: run.baseSource,
      next: run.finalSource,
    });
    expect(plan.conflict).toMatch(/proposed edits no longer match/);
    expect(reviewedProposalSource(plan, current, run)).toBeNull();
  });

  it("requires a fresh comparison when project bytes, another file, or target identity has changed", () => {
    const current = reviewProject();
    const plan = planProposalReview(current, run);

    expect(
      reviewedProposalSource(
        plan,
        { ...current, key: "new project snapshot" },
        run,
      ),
    ).toBeNull();
    expect(
      reviewedProposalSource(
        plan,
        { ...current, fileId: "replacement-id" },
        run,
      ),
    ).toBeNull();
    expect(
      reviewedProposalSource(plan, { ...current, path: "/renamed.typ" }, run),
    ).toBeNull();
    expect(reviewedProposalSource(plan, null, run)).toBeNull();
  });

  it("verifies the final source again when applying and allows an empty result", () => {
    const current = reviewProject();
    const deletion = { ...run, finalSource: "" };
    const plan = planProposalReview(current, deletion);

    expect(reviewedProposalSource(plan, current, run)).toBeNull();
    expect(reviewedProposalSource(plan, current, deletion)).toBe("");
  });
});
