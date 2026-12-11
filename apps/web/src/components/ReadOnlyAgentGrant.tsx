import { useEffect, useState } from "react";
import type { ProjectFileSnapshot } from "@galley/collab";
import { getControlResponderManager } from "../control-responder-mount.js";

/** Only selected snapshot bytes enter the read responder. No room is opened. */
export function ReadOnlyAgentGrant({
  projectId,
  files,
  onGranted,
}: {
  projectId: string;
  files: readonly ProjectFileSnapshot[];
  onGranted?: () => void;
}) {
  const manager = getControlResponderManager();
  const [picked, setPicked] = useState<string[]>([]);
  const [minutes, setMinutes] = useState(15);
  const [note, setNote] = useState("");
  const [, refresh] = useState(0);
  const grant = manager.readOnlySummary(projectId);
  useEffect(() => {
    const update = () => refresh((n) => n + 1);
    const unsub = manager.subscribe(update);
    const timer = grant
      ? setTimeout(update, Math.max(1, grant.until - Date.now() + 1))
      : undefined;
    return () => {
      unsub();
      clearTimeout(timer);
    };
  }, [manager, grant?.until]);
  if (!manager.isEnabled()) return null;
  if (grant)
    return (
      <section aria-label="Read-only snapshot" className="agent-access-caption">
        Read only until {new Date(grant.until).toLocaleTimeString()} in this
        tab. {grant.paths.join(", ")}
        <button type="button" onClick={() => manager.endReadOnly(projectId)}>
          Stop sharing selected files
        </button>
      </section>
    );
  const selected = files.filter((f) => picked.includes(f.fileId));
  return (
    <details className="agent-access-caption">
      <summary>Share selected files read only</summary>
      <p>
        Shares a snapshot with the paired agent in this tab. The agent can list,
        search and read the selected text. It cannot propose changes or compile
        the project through this grant. Use a client with file tools.
      </p>
      {onGranted && (
        <p>
          This declines the live editing request. Ask the agent to read the
          selected files instead.
        </p>
      )}
      <div style={{ maxHeight: "12rem", overflow: "auto" }}>
        {files.map((file) => (
          <label key={file.fileId} style={{ display: "block" }}>
            <input
              type="checkbox"
              checked={picked.includes(file.fileId)}
              onChange={(event) =>
                setPicked(
                  event.target.checked
                    ? [...picked, file.fileId]
                    : picked.filter((id) => id !== file.fileId),
                )
              }
            />
            {file.path}
          </label>
        ))}
      </div>
      <label>
        Duration{" "}
        <select
          value={minutes}
          onChange={(event) => setMinutes(Number(event.target.value))}
        >
          {[5, 15, 60].map((n) => (
            <option key={n} value={n}>
              {n} minutes
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={!selected.length}
        onClick={() => {
          if (manager.allowReadOnly(projectId, selected, minutes * 60_000)) {
            setNote("");
            setPicked([]);
            onGranted?.();
          } else
            setNote(
              "Check pairing and revoke any existing full access in Settings first.",
            );
        }}
      >
        Share {selected.length} selected read only
      </button>
      {note && <p role="status">{note}</p>}
    </details>
  );
}
