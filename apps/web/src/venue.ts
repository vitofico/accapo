import type { ProjectInput, SubmissionProfile } from "@galley/shared";
import { validPortableWorkbench } from "@galley/collab";
import {
  JOURNAL_FORMAT_PATH,
  journalFormatSource,
  JOURNAL_STYLES,
  type JournalStyle,
} from "./demo/journal-format.js";
import { libraryOwnerScope } from "./library-activity.js";
import { initCompiler } from "./compiler-assets.js";
import { inspectPdfInWorker } from "./pdf-inspect-client.js";
export type Venue = NonNullable<SubmissionProfile["venue"]>;
function venueLimits({
  maxPages,
  maxBytes,
  paper,
  requireEmbeddedFonts,
}: SubmissionProfile) {
  return { maxPages, maxBytes, paper, requireEmbeddedFonts };
}

/** Strip nested venue metadata before saving. Local v1 records used empty strings for unknowns. */
export function reviewedVenue({
  version,
  name,
  date,
  source,
  profile,
}: Venue): Venue {
  const limits = venueLimits(profile);
  const venue = {
    version,
    name: name.trim(),
    profile: limits,
    ...(date ? { date } : {}),
    ...(source ? { source: source.trim() } : {}),
  };
  if (
    !validPortableWorkbench(
      JSON.stringify({
        version: 1,
        bindings: [],
        evidence: [],
        reviews: [],
        submissionProfile: { ...limits, venue },
      }),
    )
  )
    throw Error(
      "Check venue limits, name, review date and public HTTPS source.",
    );
  return venue;
}

export function venueOverrides(profile: SubmissionProfile): Partial<Venue["profile"]> {
  const baseline = profile.venue?.profile;
  return baseline
    ? Object.fromEntries(
        Object.entries(venueLimits(profile)).filter(
          ([key, value]) => {
            const field = key as keyof Venue["profile"];
            return baseline[field] !== value || profile.overrideKeys?.includes(field);
          },
        ),
      )
    : {};
}

export function applyVenue(
  current: SubmissionProfile,
  venue: Venue,
): SubmissionProfile {
  const overrides = venueOverrides(current);
  const keys = Object.keys(overrides) as (keyof Venue["profile"])[];
  const overrideKeys = keys.filter(key => overrides[key] === venue.profile[key]);
  return {
    ...venue.profile, ...overrides, venue,
    ...(overrideKeys.length ? { overrideKeys } : {}),
  };
}
function venueKey() {
  const scope = libraryOwnerScope();
  if (!scope) throw new Error("Missing local profile");
  return "accapo.venues.1." + scope;
}
export function localVenues(): Venue[] {
  try {
    const data = JSON.parse(localStorage.getItem(venueKey()) ?? "[]");
    return Array.isArray(data)
      ? data.flatMap((entry) => {
          try {
            return [reviewedVenue(entry)];
          } catch {
            return [];
          }
        })
      : [];
  } catch {
    return [];
  }
}
export function storeVenue(entry: Venue): Venue[] {
  entry = reviewedVenue(entry);
  // Preserve presets that a newer or older version may have written.
  const key = venueKey();
  const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (!Array.isArray(raw)) throw Error("Unreadable venue list.");
  const entries = raw.filter(item => {
    try { return reviewedVenue(item).name !== entry.name; }
    catch { return true; }
  });
  localStorage.setItem(key, JSON.stringify([...entries, entry]));
  return localVenues();
}
export function venueStatus(item: Venue | undefined, today = Date.now()) {
  if (!item?.date || !item.source || !Number.isFinite(Date.parse(item.date)))
    return "Review date or source unknown";
  const age = today - Date.parse(item.date);
  if (age < -86400000 || age > 180 * 86400000)
    return "Check the review date before submitting · stale or future review";
  return "Author reviewed " + item.date;
}
export function variant(
  input: ProjectInput,
  style: JournalStyle,
): ProjectInput {
  return {
    ...input,
    files: input.files.map((file) =>
      file.path === JOURNAL_FORMAT_PATH
        ? { ...file, text: journalFormatSource(style) }
        : file,
    ),
  };
}
export async function compareVenues(
  input: ProjectInput,
  venues: Venue[],
  signal: AbortSignal,
  report: (text: string) => void,
) {
  const worker = await initCompiler("local");
  try {
    for (const style of JOURNAL_STYLES) {
      if (signal.aborted) return;
      const item = venues.find((v) => v.name === style.label);
      try {
        const rendered = await worker.export(variant(input, style.id));
        if (signal.aborted) return;
        if (!rendered.ok || !rendered.pdf)
          throw Error(rendered.diagnostics[0]?.message ?? "No PDF");
        const checks = await inspectPdfInWorker(
          rendered.pdf,
          item?.profile ?? {
            maxPages: 10000,
            paper: "any",
            maxBytes: 67108864,
            requireEmbeddedFonts: true,
          },
        );
        const fields = checks.checks
          .filter((row) => item || /font/i.test(row.name))
          .map((row) => row.name + " " + row.status);
        const overflow = rendered.diagnostics.filter((d) =>
          /overflow|overfull|does not fit/i.test(d.message),
        );
        if (!signal.aborted)
          report(
            [
              style.label,
              venueStatus(item),
              (checks.pageCount ?? "?") + " pages",
              ...fields,
              overflow.length + " overflow warnings",
            ].join(" · "),
          );
      } catch (error) {
        if (!signal.aborted)
          report(
            style.label +
              " · " +
              (error instanceof Error ? error.message : "Local compile failed"),
          );
      }
    }
  } finally {
    worker.dispose();
  }
}
