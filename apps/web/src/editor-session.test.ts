import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import {
  EditorSessions,
  relativePosition,
  resolvePosition,
} from "./editor-session.js";

describe("per-file editor sessions", () => {
  it("retains A → B → A undo and relative selection without undoing a collaborator", () => {
    const doc = new Y.Doc();
    const a = doc.getText("a"),
      b = doc.getText("b");
    a.insert(0, "Chapter A");
    b.insert(0, "Chapter B");
    const sessions = new EditorSessions();
    const first = sessions.get(a);
    a.insert(a.length, " local");
    first.position = {
      anchor: relativePosition(a, 9),
      head: relativePosition(a, 9),
      scrollTop: 140,
      scrollLeft: 0,
    };
    sessions.get(b);
    b.insert(b.length, " other");
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    peer.getText("a").insert(0, "Peer ");
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), "remote");
    const returned = sessions.get(a);
    expect(returned).toBe(first);
    expect(resolvePosition(a, returned.position!.head)).toBe(14);
    expect(returned.position!.scrollTop).toBe(140);
    returned.undo.undo();
    expect(a.toString()).toBe("Peer Chapter A");
    expect(b.toString()).toBe("Chapter B other");
    sessions.destroy();
    doc.destroy();
    peer.destroy();
  });
  it("bounds retained files and discards deleted-file sessions", () => {
    const doc = new Y.Doc();
    const sessions = new EditorSessions(2);
    const a = doc.getText("a"),
      b = doc.getText("b"),
      c = doc.getText("c");
    const old = sessions.get(a);
    sessions.get(b);
    sessions.get(c);
    expect(sessions.get(a)).not.toBe(old);
    const prior = sessions.get(a);
    sessions.prune(new Set([b]));
    expect(sessions.get(a)).not.toBe(prior);
    sessions.destroy();
    doc.destroy();
  });
});
