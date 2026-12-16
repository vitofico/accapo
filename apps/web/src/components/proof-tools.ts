export function pageInBounds(value: string, count: number) {
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 && page <= count;
}

export function rangeIssue(first: string, last: string, count: number) {
  if (!pageInBounds(first, count) || !pageInBounds(last, count))
    return `Choose whole pages from 1 to ${count}.`;
  return Number(first) > Number(last)
    ? "Last page must be at least the first page."
    : "";
}

/** Match literal text within one extracted run at a time. Avoid building a
 * React element for every occurrence in a long proof. */
export function readerMatches(
  pages: { text: string }[][],
  query: string,
  sensitive: boolean,
) {
  const hits: { page: number; run: number; start: number; end: number }[] = [];
  if (!query.trim()) return hits;
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(literal, sensitive ? "gu" : "giu");
  for (const [page, runs] of pages.entries()) {
    for (const [run, { text }] of runs.entries()) {
      for (const match of text.matchAll(pattern)) {
        const start = match.index;
        hits.push({ page, run, start, end: start + match[0].length });
        if (hits.length === 1001) return hits;
      }
    }
  }
  return hits;
}
