import { describe, expect, it } from "vitest";
import {
  addToast,
  endedRunText,
  initialRequest,
  parseTokenCap,
  withoutTracedText,
  type Toast,
} from "./agent-panel-state.js";
import { makeMessage, MAX_TEXT_LEN } from "./agent-sessions.js";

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

  it("never lets a long partial answer push out how the run ended", () => {
    const text = endedRunText(
      [{ type: "assistant_text", text: "x".repeat(MAX_TEXT_LEN * 2) }],
      "Stopped by you",
    );
    expect(message(text).text).toMatch(/^x+\n\nStopped by you$/);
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
