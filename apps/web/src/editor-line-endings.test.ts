import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { convertLineEndings, sharedTextOffsets } from "./editor-line-endings.js";

const WINDOWS = "one\r\ntwo\rthree\n\r\nlast";

function shared(text: string) {
  const ytext = new Y.Doc().getText("file");
  ytext.insert(0, text);
  return ytext;
}

describe("line endings of the shared text", () => {
  it("keeps editor offsets equal to the shared text, also for text a peer inserts", () => {
    const ytext = shared(WINDOWS);
    let state = EditorState.create({ doc: ytext.toString(), extensions: sharedTextOffsets });
    const peer = "added\r\n";
    ytext.insert(0, peer);
    state = state.update({ changes: { from: 0, insert: peer } }).state;
    expect(state.doc.length).toBe(ytext.length);
    expect(state.sliceDoc(state.doc.length - 4)).toBe("last");
  });

  it("converts once, keeps anchors on their words and adds no undo step", () => {
    const ytext = shared(WINDOWS);
    const undo = new Y.UndoManager(ytext);
    const anchor = Y.createRelativePositionFromTypeIndex(ytext, WINDOWS.indexOf("last"));
    convertLineEndings(ytext);
    const converted = "one\ntwo\nthree\n\nlast";
    expect(ytext.toString()).toBe(converted);
    expect(Y.createAbsolutePositionFromRelativePosition(anchor, ytext.doc!)?.index).toBe(converted.indexOf("last"));
    expect(undo.undoStack).toHaveLength(0);

    let updates = 0;
    ytext.doc!.on("update", () => updates++);
    convertLineEndings(ytext);
    expect(updates).toBe(0);
  });

  it("gives the same text when two writers open the file at once", () => {
    const first = shared("one\r\ntwo\r\n");
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(first.doc!));
    convertLineEndings(first);
    convertLineEndings(other.getText("file"));
    Y.applyUpdate(other, Y.encodeStateAsUpdate(first.doc!));
    expect(other.getText("file").toString()).toBe("one\ntwo\n");
  });
});
