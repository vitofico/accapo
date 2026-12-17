import { CONTROL_LIMITS } from "@galley/collab";

const encoder = new TextEncoder();

/** Pages are opt-in. Older kernels expect their original arrays or rendered text. */
export function controlPage<T, R>(
  rows: readonly T[],
  offset: unknown,
  limit: number,
  pick: (row: T) => R,
  byteBudget: number = CONTROL_LIMITS.maxResponseBytes,
) {
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > rows.length)
    throw new Error("Invalid page offset");
  const items: R[] = [];
  let remaining = byteBudget - 64; // allow for the envelope and nextOffset
  for (const row of rows.slice(offset, offset + limit)) {
    const item = pick(row);
    remaining -= encoder.encode(JSON.stringify(item)).length + 1;
    if (remaining < 0) {
      if (!items.length) throw new Error("Entry exceeds mailbox budget");
      break;
    }
    items.push(item);
  }
  const end = offset + items.length;
  return { items, ...(end < rows.length ? { nextOffset: end } : {}) };
}
