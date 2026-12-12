import { useEffect, useRef, useState } from "react";
import type { ProjectInput, SubmissionProfile } from "@galley/shared";
import { JOURNAL_STYLES, type JournalStyle } from "../demo/journal-format.js";
import {
  compareVenues,
  localVenues,
  storeVenue,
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
  const [name, setName] = useState(target ?? "");
  const [url, setUrl] = useState("");
  const [date, setDate] = useState("");
  const [message, setMessage] = useState("");
  const [rows, setRows] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    setName(target ?? "");
    setUrl("");
    setDate("");
  }, [target]);
  useEffect(() => {
    setRows([]);
    setRunning(false);
    return () => controller.current?.abort();
  }, [revision]);
  const item = records.find((entry) => entry.name === name.trim());
  return (
    <>
      <p>
        {target ?? "Custom venue"} ·{" "}
        {venueStatus(records.find((v) => v.name === (target ?? name.trim())))}
      </p>
      <details>
        <summary>My venue rules</summary>
        <p>
          Layout examples have no official rules. Save the limits below under a
          venue name on this device. Apply them explicitly, then save the
          project profile to include those limits in the manuscript.
        </p>
        <label>
          Venue
          <input
            list="venue-list"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setUrl("");
              setDate("");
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
            <p>Current · {rules(profile)}</p>
            <button
              type="button"
              onClick={() => {
                apply(item.profile);
                setUrl(item.source);
                setDate(item.date);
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
          disabled={!name.trim() || !Number.isInteger(profile.maxPages)}
          onClick={() => {
            if (
              item &&
              !window.confirm("Replace saved rules for " + item.name + "?")
            )
              return;
            try {
              if (url && new URL(url).protocol !== "https:") throw Error();
              setRecords(
                storeVenue({
                  version: 1,
                  name: name.trim(),
                  date,
                  source: url,
                  profile,
                }),
              );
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
