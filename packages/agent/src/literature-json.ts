import { type CitationEntry, dedupeEntries, makeCiteKey } from "./citation.js";
import type { LiteratureSearchOutcome } from "./literature-search.js";

export async function fetchSearchJson(
  fetcher: typeof fetch,
  url: string,
): Promise<
  { ok: true; json: object } | Extract<LiteratureSearchOutcome, { ok: false }>
> {
  let res: Response;
  try {
    res = await fetcher(url, {
      headers: { accept: "application/json" },
    });
  } catch {
    return { ok: false, reason: "network" };
  }
  if (!res.ok) return { ok: false, reason: "server" };

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof json !== "object" || json === null)
    return { ok: false, reason: "malformed" };
  return { ok: true, json };
}

export function searchEntries(
  mapped: CitationEntry[],
): LiteratureSearchOutcome {
  const deduped = dedupeEntries(mapped);
  const used = new Set<string>();
  const out: CitationEntry[] = [];
  for (const entry of deduped) {
    const key = makeCiteKey(entry, used);
    used.add(key);
    out.push({ ...entry, key });
  }
  return { ok: true, entries: out };
}
