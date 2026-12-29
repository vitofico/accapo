/** The largest line table compared. A bigger change is applied as one span. */
const MAX_LINE_PAIRS = 4_000_000;

/**
 * The lengths of the shared start and the shared end of `a` and `b`, which do not
 * overlap. Neither cuts a surrogate pair: Yjs replaces both halves of a cut pair.
 */
function sharedEnds(a: string, b: string): { prefix: number; suffix: number } {
  const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
  const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  if (prefix > 0 && isHigh(a.charCodeAt(prefix - 1))) prefix -= 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  if (suffix > 0 && isLow(a.charCodeAt(a.length - suffix))) suffix -= 1;
  return { prefix, suffix };
}

/** Replace `[from, to)` of the old text with `insert`. */
interface Hunk {
  from: number;
  to: number;
  insert: string;
}

/** The changes between two texts, line by line (longest common subsequence), in order. */
function lineHunks(before: string, after: string): Hunk[] {
  const whole = [{ from: 0, to: before.length, insert: after }];
  const a = before.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const b = after.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const width = b.length + 1;
  if (a.length * b.length > MAX_LINE_PAIRS) return whole;
  // common[i * width + j] = the most lines shared by a[i..] and b[j..].
  const common = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const hunks: Hunk[] = [];
  let hunk: Hunk | null = null;
  let offset = 0;
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      offset += a[i]!.length;
      i += 1;
      j += 1;
      hunk = null;
      continue;
    }
    if (!hunk) hunks.push((hunk = { from: offset, to: offset, insert: "" }));
    const removes =
      j >= b.length ||
      (i < a.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!);
    if (removes) {
      offset += a[i]!.length;
      hunk.to = offset;
      i += 1;
    } else {
      hunk.insert += b[j]!;
      j += 1;
    }
  }
  return hunks;
}

/**
 * Turn a `Y.Text`'s content into `target` by changing only the lines that differ,
 * and in each changed place only the span between the shared start and end. Must be
 * called inside a transaction. The text in between keeps its author, and a disjoint
 * concurrent edit there merges where it was made.
 */
export function applyMinimalDiff(text: import("yjs").Text, target: string): void {
  const current = text.toString();
  if (current === target) return;
  // Compare whole lines, from the first line that differs to the last.
  const ends = sharedEnds(current, target);
  const start = ends.prefix === 0 ? 0 : current.lastIndexOf("\n", ends.prefix - 1) + 1;
  const newline = current.indexOf("\n", current.length - ends.suffix);
  const tail = newline === -1 ? 0 : current.length - newline - 1;
  const hunks = lineHunks(
    current.slice(start, current.length - tail),
    target.slice(start, target.length - tail),
  );
  // Last to first, so that the earlier offsets stay valid.
  for (const hunk of hunks.reverse()) {
    const old = current.slice(start + hunk.from, start + hunk.to);
    const { prefix, suffix } = sharedEnds(old, hunk.insert);
    const at = start + hunk.from + prefix;
    const deleteLen = old.length - prefix - suffix;
    const insert = hunk.insert.slice(prefix, hunk.insert.length - suffix);
    if (deleteLen > 0) text.delete(at, deleteLen);
    if (insert.length > 0) text.insert(at, insert);
  }
}
