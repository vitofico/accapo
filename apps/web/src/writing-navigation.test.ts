import { it, expect } from "vitest";
import * as Y from "yjs";
import { WritingNavigation } from "./writing-navigation.js";
import { relativePosition, resolvePosition } from "./editor-session.js";

it("returns through diagnostic and search locations, skips deletion and anchors concurrent text", () => {
  const doc = new Y.Doc();
  const text = doc.getText("a");
  text.insert(0, "paragraph");
  const point = (fileId: string, offset: number) => ({
    fileId,
    position: relativePosition(text, offset),
  });
  const nav = new WritingNavigation();
  nav.record(point("a", 3));
  nav.record(point("b", 5));
  text.insert(0, "Peer ");
  const b = nav.move("back", point("c", 0), () => true)!;
  expect(b.fileId).toBe("b");
  const a = nav.move("back", b, () => true)!;
  expect(a.fileId).toBe("a");
  expect(resolvePosition(text, a.position)).toBe(8);
  expect(nav.move("forward", a, (l) => l.fileId !== "b")?.fileId).toBe("c");
  nav.record(a);
  expect(nav.canForward).toBe(false);
  doc.destroy();
});
