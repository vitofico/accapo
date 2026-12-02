/** The demo's portable settings file is the only source the picker writes. */
export const JOURNAL_FORMAT_PATH = "/journal-format.typ";
export const JOURNAL_FORMAT_IMPORT = '#import "journal-format.typ": style';

export const JOURNAL_STYLES = [
  { id: "ieee-access", label: "IEEE Access" },
  { id: "sensors", label: "Sensors" },
  { id: "applied-energy", label: "Applied Energy" },
  { id: "scientific-reports", label: "Scientific Reports" },
] as const;

export type JournalStyle = (typeof JOURNAL_STYLES)[number]["id"];

const FORMAT_HEADER = "// Galley journal layout demo\n";

function assignment(style: JournalStyle): string {
  return `#let style = "${style}"\n`;
}

export function journalFormatSource(style: JournalStyle): string {
  return FORMAT_HEADER + assignment(style);
}

/** Recognize only the demo contract and the canonical settings value. */
export function readJournalStyle(
  mainText: string,
  formatText: string,
): JournalStyle | undefined {
  if (!mainText.split("\n").includes(JOURNAL_FORMAT_IMPORT)) return undefined;
  const [prefix, ...records] = formatText.split(FORMAT_HEADER);
  if (prefix !== "") return undefined;
  let style: JournalStyle | undefined;
  // Concurrent CRDT replacements can retain both complete records. Typst and
  // the picker use the last assignment, and the next selection compacts them.
  for (const record of records) {
    style = JOURNAL_STYLES.find(({ id }) => record === assignment(id))?.id;
    if (!style) return undefined;
  }
  return style;
}
