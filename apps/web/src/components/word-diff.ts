import { diffWordsWithSpace } from "diff";
export function wordDiff(
  before: string,
  after: string,
  side: "before" | "after",
) {
  return diffWordsWithSpace(before, after)
    .filter((part) => (side === "before" ? !part.added : !part.removed))
    .map((part) => ({
      text: part.value,
      changed: Boolean(part.added || part.removed),
    }));
}
