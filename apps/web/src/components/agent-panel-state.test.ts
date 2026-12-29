import { describe, expect, it } from "vitest";
import {
  addToast,
  chatSummary,
  endedRunText,
  initialRequest,
  parseTokenCap,
  withoutTracedText,
  type Toast,
} from "./agent-panel-state.js";
import { makeMessage, makeSession, MAX_TEXT_LEN } from "./agent-sessions.js";

const message = (text: string) =>
  makeMessage({ role: "assistant", text, at: 1 });

describe("agent panel state", () => {
  it("offers the example request only before the first conversation", () => {
    expect(initialRequest([{ messages: [] }])).toContain("demo section");
    expect(
      initialRequest([{ messages: [] }, { messages: [message("Done")] }]),
    ).toBe("");
  });

  it("shows a repeated notice once and at most three notices", () => {
    const push = (list: Toast[], id: number, text: string) =>
      addToast(list, { id, kind: "error", message: text });
    let toasts: Toast[] = [];
    for (let id = 1; id <= 5; id += 1) toasts = push(toasts, id, "Refused");
    // The new id is what outlives the first notice's timer.
    expect(toasts).toEqual([{ id: 5, kind: "error", message: "Refused" }]);
    for (const text of ["A", "B", "C"])
      toasts = push(toasts, toasts.at(-1)!.id + 1, text);
    expect(toasts.map((toast) => toast.message)).toEqual(["A", "B", "C"]);
  });

  it("keeps an Undo for each of two deleted chats with the same title", () => {
    const deleted = { session: makeSession(1), wasActive: true };
    const notice = { kind: "notice", message: "Deleted", deleted } as const;
    const toasts = addToast(addToast([], { id: 1, ...notice }), {
      id: 2,
      ...notice,
    });
    expect(toasts.map((toast) => toast.id)).toEqual([1, 2]);
  });

  it("tells chats apart by privacy, length and age", () => {
    const minute = 60_000;
    const summary = (age: number, count: number, ephemeral = false) =>
      chatSummary(
        {
          ephemeral,
          updatedAt: 0,
          messages: Array.from({ length: count }, () => message("Hi")),
        },
        age,
      );
    expect(summary(0, 0)).toBe("0 messages · just now");
    expect(summary(5 * minute, 1)).toBe("1 message · 5 minutes ago");
    expect(summary(3 * 60 * minute, 4, true)).toBe(
      "Private · 4 messages · 3 hours ago",
    );
    expect(summary(49 * 60 * minute, 2)).toBe("2 messages · 2 days ago");
  });

  it("never lets a long partial answer push out how the run ended", () => {
    const text = endedRunText(
      [{ type: "assistant_text", text: "x".repeat(MAX_TEXT_LEN * 2) }],
      "Stopped by you",
    );
    expect(message(text).text).toMatch(
      /^x+… \(shortened to save space\)\n\nStopped by you$/,
    );
    expect(endedRunText([], "Stopped by you")).toBe("Stopped by you");
  });

  it("leaves out only the text the visible trace already shows", () => {
    const [earlier, last] = [
      message("Earlier"),
      message("Partial\n\nStopped by you"),
    ];
    const texts = (rest: string) =>
      withoutTracedText([earlier, last], { id: last.id, rest }).map(
        (entry) => entry.text,
      );
    expect(texts("")).toEqual(["Earlier"]);
    expect(texts("Stopped by you")).toEqual(["Earlier", "Stopped by you"]);
    expect(withoutTracedText([earlier, last], null)).toHaveLength(2);
  });

  it("reads an empty or negative cap as no cap", () => {
    expect(["", "-5", "abc", "5000"].map(parseTokenCap)).toEqual([
      0, 0, 0, 5000,
    ]);
  });
});
