export function editorialMarkers(text: string, limit = Infinity) {
  let offset = 0,
    line = 1;
  const markers = [];
  for (const match of text.matchAll(
    /\b(?:TODO|FIXME|XXX|TBD)\b|\[\[[^\[\]]*\]\]/g,
  )) {
    if (markers.length >= limit) break;
    const from = match.index!;
    while (offset < from) if (text[offset++] === "\n") line++;
    markers.push({ text: match[0], from, line });
  }
  return markers;
}

/** Deterministic token inventory: attention cues, never factual validation. */
export interface MeaningChange {
  kind: string;
  removed: string[];
  added: string[];
}
const patterns: [string, RegExp][] = [
  [
    "Numbers, dates and units",
    /[+−-]?\b\d+(?:[.,:/-]\d+)*(?:[eE][+-]?\d+)?(?:\s?(?:%|kg|mg|g|km|cm|mm|m|ms|s|h|Hz|kWh|MW|USD|EUR))?(?!\w)/g,
  ],
  ["Citation and reference keys", /@[\p{L}\p{N}_][\p{L}\p{N}_.:-]*(?<![.:])/gu],
  [
    "Obligation and certainty wording",
    /\b(?:must|shall|should|may|might|will|always|never|not)\b/gi,
  ],
];
export function meaningChanges(base: string, next: string): MeaningChange[] {
  return patterns.flatMap(([kind, pattern]) => {
    const before = base.match(pattern) ?? [];
    const after = next.match(pattern) ?? [];
    const subtract = (a: string[], b: string[]) => {
      // Compare multisets in linear time while preserving source order.
      const counts = new Map<string, number>();
      for (const token of b) counts.set(token, (counts.get(token) ?? 0) + 1);
      return a.filter((token) => {
        const count = counts.get(token) ?? 0;
        if (!count) return true;
        counts.set(token, count - 1);
        return false;
      });
    };
    const removed = subtract(before, after),
      added = subtract(after, before);
    return removed.length || added.length ? [{ kind, removed, added }] : [];
  });
}
