import { expect, it } from "vitest";
import * as Y from "yjs";
import {
  JOURNAL_FORMAT_IMPORT,
  JOURNAL_STYLES,
  journalFormatSource,
  readJournalStyle,
} from "./journal-format.js";

it("only recognizes the demo's canonical format and active main file", () => {
  for (const { id } of JOURNAL_STYLES) {
    expect(
      readJournalStyle(JOURNAL_FORMAT_IMPORT, journalFormatSource(id)),
    ).toBe(id);
  }
  expect(
    readJournalStyle("= Ordinary document", journalFormatSource("ieee-access")),
  ).toBeUndefined();
  expect(
    readJournalStyle(JOURNAL_FORMAT_IMPORT, '#let style = "sensors"\n'),
  ).toBeUndefined();
  expect(
    readJournalStyle(
      JOURNAL_FORMAT_IMPORT,
      journalFormatSource("sensors") + "extra content",
    ),
  ).toBeUndefined();
});

it("recognizes the last complete assignment when two format selections merge", () => {
  const left = new Y.Doc();
  const right = new Y.Doc();
  const initial = journalFormatSource("ieee-access");
  left.getText("format").insert(0, initial);
  Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
  for (const [doc, choice] of [
    [left, "sensors"],
    [right, "applied-energy"],
  ] as const) {
    doc.transact(() => {
      const text = doc.getText("format");
      text.delete(0, text.length);
      text.insert(0, journalFormatSource(choice));
    });
  }
  Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
  const merged = left.getText("format").toString();
  const expected = merged.endsWith(journalFormatSource("sensors"))
    ? "sensors"
    : "applied-energy";
  expect(merged).toContain(journalFormatSource("sensors"));
  expect(merged).toContain(journalFormatSource("applied-energy"));
  expect(readJournalStyle(JOURNAL_FORMAT_IMPORT, merged)).toBe(expected);
  left.destroy();
  right.destroy();
});
