import { it, expect } from "vitest";
import { completionKey } from "./completion-key.js";
it("keeps suggestion confirmation, multiline entry and IME away from Send", () => {
  expect(completionKey("Enter", 3, 1)).toEqual({ action: "choose", index: 1 });
  expect(completionKey("Tab", 3, 1)?.action).toBe("choose");
  expect(completionKey("ArrowUp", 3, 0)?.index).toBe(2);
  expect(completionKey("Escape", 3, 1)?.action).toBe("dismiss");
  expect(completionKey("Enter", 3, 1, true)).toBeNull();
  expect(completionKey("Enter", 3, 1, false, true)).toBeNull();
  expect(completionKey("Enter", 0, 0)).toBeNull();
});
