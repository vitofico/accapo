/** Enough to keep a disk busy, far below the number of files a process may open. */
const AT_ONCE = 32;

/** `items.map(read)`, in the same order, with at most 32 reads open at a time. */
export async function readMany<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE)
    out.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(read))));
  return out;
}
