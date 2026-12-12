import { useEffect, useRef, useState } from "react";
import type { ProjectInput, SubmissionProfile } from "@galley/shared";
import { JOURNAL_STYLES, type JournalStyle } from "../demo/journal-format.js";
import {
  applyVenue,
  compareVenues,
  localVenues,
  reviewedVenue,
  storeVenue,
  venueOverrides,
  venueStatus,
} from "../venue.js";

function rules(p: SubmissionProfile) {
  return [
    p.maxPages + " pages",
    p.maxBytes + " bytes",
    p.paper,
    p.requireEmbeddedFonts ? "embedded fonts required" : "fonts unchecked",
  ].join(" · ");
}
export function VenueProfiles({
  profile,
  apply,
  input,
  style,
  revision,
}: {
  profile: SubmissionProfile;
  apply: (profile: SubmissionProfile) => void;
  input: ProjectInput | null;
  style: JournalStyle | undefined;
  revision: string;
}) {
  const [records, setRecords] = useState(localVenues);
  const target = JOURNAL_STYLES.find((s) => s.id === style)?.label;
  const attached = profile.venue;
  const overrides = Object.keys(venueOverrides(profile));
  const [name, setName] = useState(target ?? "");
  const [url, setUrl] = useState("");
  const [date, setDate] = useState("");
  const [message, setMessage] = useState("");
  const [rows, setRows] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    setName(attached?.name ?? target ?? "");
    setUrl(attached?.source ?? "");
    setDate(attached?.date ?? "");
  }, [target, attached]);
  useEffect(() => {
    setRows([]);
    setRunning(false);
    return () => controller.current?.abort();
  }, [revision]);
  const item = records.find((entry) => entry.name === name.trim());
  const proposed = () =>
    reviewedVenue({
      version: 1,
      name,
      date,
      source: url,
      profile,
    });
  return (
    <>
      <p>
        Layout example · {target ?? "Custom"}. Submission rules ·{" "}
        {attached ? (
          <>
            {attached.name} · v{attached.version} · {venueStatus(attached)} ·{" "}
            {attached.date || "Date unknown"} ·{" "}
            {attached.source || "Source unknown"}
            {overrides.length > 0 &&
              " · Manuscript overrides apply. Check the reviewed limits below."}
          </>
        ) : (
          "Venue unknown. Check the current limits before export."
        )}
      </p>
      <details>
        <summary>My venue rules</summary>
        <p>
          Layout examples have no official rules. Attach your reviewed rules,
          then save the submission profile to share the venue, date and public
          source with this project. A device preset is optional.
        </p>
        <p>Current · {rules(profile)}</p>
        {attached && <p>Reviewed limits · {rules(attached.profile)}</p>}
        {attached && overrides.length > 0 && (
          <button
            type="button"
            onClick={() => apply({ ...attached.profile, venue: attached })}
          >
            Reset overrides to reviewed limits
          </button>
        )}
        <label>
          Venue
          <input
            list="venue-list"
            maxLength={160}
            value={name}
            onChange={(event) => {
              const next = records.find(
                (entry) => entry.name === event.target.value.trim(),
              );
              setName(event.target.value);
              setUrl(next?.source ?? "");
              setDate(next?.date ?? "");
            }}
          />
        </label>
        <datalist id="venue-list">
          {Array.from(
            new Set([
              ...JOURNAL_STYLES.map((s) => s.label),
              ...records.map((v) => v.name),
            ]),
          ).map((label) => (
            <option key={label} value={label} />
          ))}
        </datalist>
        {item && (
          <>
            <p>
              Saved · {rules(item.profile)} · {item.source || "Source unknown"}{" "}
              · {venueStatus(item)}
            </p>
            <p>
              After applying · {rules(applyVenue(profile, item))}
              {overrides.length ? " · keeps manuscript overrides" : ""}
            </p>
            <button
              type="button"
              onClick={() => {
                apply(applyVenue(profile, item));
                setMessage(
                  "Rules applied. Save the submission profile to keep them in this project.",
                );
              }}
            >
              Apply saved rules
            </button>
          </>
        )}
        <label>
          Source URL
          <input
            type="url"
            maxLength={2048}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label>
          Reviewed on
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={!name.trim()}
          onClick={() => {
            try {
              const venue = proposed();
              apply({ ...venue.profile, venue });
              setMessage(
                "Current limits attached. Save the submission profile to keep them in this project.",
              );
            } catch {
              setMessage(
                "Check the venue name, limits, review date and public HTTPS source.",
              );
            }
          }}
        >
          Attach current limits as reviewed rules
        </button>
        <button
          type="button"
          disabled={!name.trim() || !Number.isInteger(profile.maxPages)}
          onClick={() => {
            if (
              item &&
              !window.confirm("Replace saved rules for " + item.name + "?")
            )
              return;
            try {
              setRecords(storeVenue(proposed()));
              setMessage("Rules saved on this device.");
            } catch {
              setMessage("Check the HTTPS source and browser storage.");
            }
          }}
        >
          Save current limits for venue
        </button>
        {style && input && (
          <>
            <button
              type="button"
              disabled={running}
              onClick={async () => {
                const run = new AbortController();
                controller.current = run;
                setRows([]);
                setRunning(true);
                setMessage("");
                try {
                  await compareVenues(input, records, run.signal, (text) =>
                    setRows((old) => [...old, text]),
                  );
                } catch {
                  if (!run.signal.aborted)
                    setMessage("Local compiler unavailable.");
                } finally {
                  if (controller.current === run) setRunning(false);
                }
              }}
            >
              Compare four local PDF layouts
            </button>
            {running && (
              <button
                type="button"
                onClick={() => {
                  controller.current?.abort();
                  setMessage("Remaining layouts cancelled.");
                }}
              >
                Cancel queue
              </button>
            )}
            <ol>
              {rows.map((row, i) => (
                <li key={i}>{row}</li>
              ))}
            </ol>
          </>
        )}
        <p role="status">{message}</p>
      </details>
    </>
  );
}
