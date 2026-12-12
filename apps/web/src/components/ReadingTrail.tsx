import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Y from "yjs";
import type { CollabProject } from "@galley/collab";
import { resolvePosition } from "../editor-session.js";
import type { WritingLocation } from "../writing-navigation.js";
import {
  consumeReviews,
  portableDigest,
  reading,
  remember,
  type Reading,
  type Stop,
} from "../portable-receipt.js";

function bookmark(where: WritingLocation | null, name: string) {
  return (
    where && {
      fileId: where.fileId,
      name,
      position: Array.from(Y.encodeRelativePosition(where.position)),
    }
  );
}
export function locateStop(project: CollabProject, stop: Stop) {
  try {
    const file = project.getFile(stop.fileId);
    if (!file || file.deleted) return null;
    const text = project.fileText(file.fileId);
    return text
      ? resolvePosition(
          text,
          Y.decodeRelativePosition(Uint8Array.from(stop.position)),
        )
      : null;
  } catch {
    return null;
  }
}

export function useReadingMemory(
  id: string | undefined,
  ready: boolean,
  current: () => WritingLocation | null,
  open: number,
  revision: string,
) {
  const [reviews, setReviews] = useState(false);
  const latest = useRef({ current, open, revision });
  latest.current = { current, open, revision };
  // Capture the CodeMirror selection before child refs detach on a library switch.
  useLayoutEffect(() => {
    if (!id || !ready) return;
    if (consumeReviews(id)) setReviews(true);
    function save() {
      if (!id) return;
      const prefs = reading(id);
      if (!prefs.remember && !prefs.tasks) return;
      const state = latest.current;
      const last =
        prefs.remember && bookmark(state.current(), "Resume writing");
      remember(id, {
        ...(last ? { last } : {}),
        ...(prefs.tasks
          ? {
              tasks: {
                open: state.open,
                revision: state.revision,
                at: Date.now(),
              },
            }
          : {}),
      });
    }
    const hide = () => {
      if (document.hidden) save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hide);
      save();
    };
  }, [id, ready]);
  return reviews;
}

export function ReadingTrail({
  id,
  project,
  current,
  jump,
  open,
  revision,
}: {
  id: string;
  project: CollabProject;
  current: () => WritingLocation | null;
  jump: (fileId: string, offset: number) => void;
  open: number;
  revision: string;
}) {
  const [saved, setSaved] = useState(() => reading(id));
  useEffect(() => {
    const refresh = () => {
      setSaved(reading(id));
      setComparison(undefined);
    };
    window.addEventListener("accapo-copy-verified", refresh);
    return () => window.removeEventListener("accapo-copy-verified", refresh);
  }, [id]);
  const [name, setName] = useState("");
  const [error, setError] = useState(false);
  const [back, setBack] = useState<Stop | null>(null);
  const [comparison, setComparison] = useState<{
    revision: string;
    matches: boolean;
  }>();
  const trail = Array.isArray(saved.trail) ? saved.trail : [];
  function change(patch: Partial<Reading>) {
    const ok = remember(id, patch);
    setError(!ok);
    if (ok) setSaved(reading(id));
  }
  function link(stop: Stop) {
    const offset = locateStop(project, stop);
    return (
      <button
        type="button"
        disabled={offset === null}
        onClick={() => {
          if (!back) setBack(bookmark(current(), "Return to starting point"));
          if (stop === back) setBack(null);
          if (offset !== null) jump(stop.fileId, offset);
        }}
      >
        {stop.name}
        {offset === null && " · unresolved"}
      </button>
    );
  }
  return (
    <section className="reading-trail">
      {saved.last && link(saved.last)}
      <details>
        <summary>Reading trail and reminders</summary>
        <p>
          Saved on this device only. Use short labels without sensitive text.
        </p>
        <label>
          <input
            type="checkbox"
            checked={!!saved.remember}
            onChange={(event) =>
              change(
                event.target.checked
                  ? { remember: true }
                  : { remember: false, last: null },
              )
            }
          />
          Remember my cursor when leaving
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!saved.tasks}
            onChange={(event) =>
              change({
                tasks: event.target.checked
                  ? { open, revision, at: Date.now() }
                  : null,
              })
            }
          />
          Show open comment count in Library
        </label>
        <ol>
          {trail.map((stop, i) => (
            <li key={i}>
              {link(stop)}{" "}
              <button
                type="button"
                aria-label={"Remove stop " + (i + 1)}
                onClick={() =>
                  change({ trail: trail.filter((_, j) => i !== j) })
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ol>
        <input
          aria-label="Reading stop name"
          placeholder="Stop name"
          value={name}
          maxLength={70}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="button"
          disabled={!name.trim() || trail.length >= 100}
          onClick={() => {
            const stop = bookmark(current(), name.trim());
            if (stop) {
              change({ trail: [...trail, stop] });
              setName("");
            }
          }}
        >
          Add current position
        </button>
        {back && link(back)}
        {saved.requested && (
          <p>
            Download requested {new Date(saved.requested.at).toLocaleString()}.
            Delivery unconfirmed.
          </p>
        )}
        {saved.verified && (
          <>
            <p>
              Archive checked {new Date(saved.verified.at).toLocaleString()}.
            </p>
            <button
              type="button"
              onClick={() =>
                void portableDigest(project.snapshot())
                  .then((digest) =>
                    setComparison({
                      revision,
                      matches: digest === saved.verified?.digest,
                    }),
                  )
                  .catch(() => setError(true))
              }
            >
              Compare with verified copy
            </button>
            {comparison?.revision === revision && (
              <p role="status">
                {comparison.matches
                  ? "Verified copy matches current files."
                  : "Files differ from the verified copy."}
              </p>
            )}
          </>
        )}
        {error && (
          <p role="alert">
            This browser could not save or compare your local information.
          </p>
        )}
      </details>
    </section>
  );
}
