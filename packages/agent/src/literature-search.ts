/**
 * Roadmap #17.4: literature search — PURE core + a single injected-fetch IO seam.
 *
 * Feeds Galley's `@`-cite source from a live metadata search. Queries Crossref's
 * public works-search endpoint (`https://api.crossref.org/works?query=…`) through
 * an INJECTED `fetch` — never the global — exactly mirroring citation.ts's
 * resolver posture: fixed host, no credentials, no full-text (read-only
 * metadata). Each result item is a Crossref message envelope, so we reuse
 * citation.ts's `crossrefToEntry`, then `dedupeEntries` and assign stable keys
 * via `makeCiteKey`; the output is ready for `toHayagriva`.
 *
 * A failed request is a typed outcome, never a throw and never an empty list, so
 * "couldn't reach Crossref" cannot read as "no matches".
 */
import { clampRows, fetchSearchJson, searchEntries } from "./literature-json.js";
import {
  type CitationEntry,
  type CrossrefMessage,
  crossrefToEntry,
} from "./citation.js";

const CROSSREF_WORKS_HOST = "https://api.crossref.org/works";

/**
 * Build the fixed-host Crossref works-search URL for a query. No credentials, no
 * full-text — read-only metadata search only. Pure.
 */
export function buildSearchUrl(query: string, rows?: number): string {
  const params = new URLSearchParams({
    query: query.trim(),
    rows: String(clampRows(rows)),
  });
  return `${CROSSREF_WORKS_HOST}?${params.toString()}`;
}

/** The Crossref works-search envelope: `{ message: { items: [...] } }`. */
interface CrossrefSearchEnvelope {
  message?: { items?: CrossrefMessage[] };
}

/**
 * The outcome of a literature search. Crucially distinguishes a GENUINE empty
 * result set (`{ ok: true, entries: [] }` — Crossref answered, nothing matched)
 * from a FAILED request the user should hear about:
 *   - `network`   — the fetch threw (offline, DNS, CORS/CSP block, aborted).
 *   - `server`    — Crossref answered non-2xx (rate-limited 429, 5xx, …).
 *   - `malformed` — the body wasn't the expected `{ message: { items: [] } }`.
 * Without the distinction a blocked request looks identical to a query that found
 * nothing.
 */
export type LiteratureSearchOutcome =
  | { ok: true; entries: CitationEntry[] }
  | { ok: false; reason: "network" | "server" | "malformed" };

/**
 * Search Crossref for works matching `query`, returning a {@link LiteratureSearchOutcome}
 * that separates real failures from an honestly-empty result set. Uses ONLY the
 * injected `opts.fetch` (auditable + offline-testable). An empty/whitespace query
 * short-circuits to `{ ok: true, entries: [] }` without touching the network.
 */
export async function searchLiteratureDetailed(
  query: string,
  opts: { fetch: typeof fetch; rows?: number },
): Promise<LiteratureSearchOutcome> {
  if (typeof query !== "string" || query.trim().length === 0) {
    return { ok: true, entries: [] };
  }

  const response = await fetchSearchJson(opts.fetch, buildSearchUrl(query, opts.rows));
  if (!response.ok) return response;
  const { json } = response;
  const items = (json as CrossrefSearchEnvelope).message?.items;
  // An empty `items` array is a real "no matches"; a MISSING array is a body we
  // didn't understand (malformed) — the two must not collapse together.
  if (!Array.isArray(items)) return { ok: false, reason: "malformed" };

  // Map each item through the shared Crossref→entry adapter; drop items with no
  // usable metadata (mirrors fetchCitation's "had no usable metadata" guard).
  const mapped: CitationEntry[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const entry = crossrefToEntry({ message: item });
    if (!entry.title && (!entry.author || entry.author.length === 0)) continue;
    mapped.push(entry);
  }

  return searchEntries(mapped);
}
