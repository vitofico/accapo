import { describe, expect, it } from "vitest";
import {
  CollabProject,
  getFileProposal,
  publishFileProposal,
} from "@galley/collab";
import { checkMailboxReview } from "./mailbox-review.js";
const author = { kind: "human", userId: "owner" } as const;
describe("pending mailbox scratch compilation", () => {
  it("reports malformed proposed source without changing the live project or applying the proposal", async () => {
    const project = new CollabProject();
    try {
      project.seedIfPristine(
        [{ path: "/main.typ", text: "= Live manuscript" }],
        "/main.typ",
        author,
      );
      const id = await publishFileProposal(
        project,
        {
          request: "Hosted change",
          ops: [
            {
              kind: "edit",
              path: "/main.typ",
              baseText: "= Live manuscript",
              proposedText: "#broken(",
              blocks: [],
            },
          ],
        },
        { kind: "agent", runId: "hosted" },
      );
      const record = getFileProposal(project, id)!;
      const before = project.encodeState();
      const result = await checkMailboxReview(
        before,
        [record],
        async () => undefined,
        async (input) => ({
          ok: false,
          diagnostics: [
            {
              severity: "error",
              message:
                input.files[0]!.text === "#broken("
                  ? "Unclosed delimiter"
                  : "wrong source",
            },
          ],
          pageCount: null,
          durationMs: 1,
        }),
      );
      expect(result).toMatchObject({
        status: "checked",
        check: { ok: false, diagnostics: [{ message: "Unclosed delimiter" }] },
      });
      expect(project.encodeState()).toEqual(before);
      expect(project.toProjectInput()?.files[0]?.text).toBe(
        "= Live manuscript",
      );
      expect(getFileProposal(project, id)?.status).toBe("pending");
    } finally {
      project.destroy();
    }
  });
});
