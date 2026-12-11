import { useEffect, useState } from "react";
import type { Project } from "@galley/shared";
import type { AuthUser } from "../auth-gate.js";
import { loadLocalProfile } from "../local-profile.js";
import { IdbProjectStore } from "../idb-project-store.js";
import { buildDeviceDataExport } from "../account-device-data.js";
import { subscribeLiveProjectDrafts } from "../project-live-sessions.js";
import { downloadBytes } from "../download.js";

/** Host service credentials never enter the browser; this checklist records only device work. */
export function AccountDataPanel({ user }: { user: AuthUser | null }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [backupDone, setBackupDone] = useState(false);
  const [exportReady, setExportReady] = useState(false);
  const [sharedReviewed, setSharedReviewed] = useState(false);
  useEffect(() => subscribeLiveProjectDrafts(() => { setBackupDone(false); setExportReady(false); }), []);
  useEffect(() => {
    let alive = true;
    void new IdbProjectStore()
      .listProjectsForUser(loadLocalProfile().userId)
      .then((list) => {
        if (alive) setProjects(list);
      })
      .catch(() => {
        if (alive)
          setError(
            "Could not load this browser’s project inventory. No data was removed.",
          );
      });
    return () => {
      alive = false;
    };
  }, []);
  const exportDevice = async () => {
    if (!projects || busy) return;
    setBusy(true);
    setBackupDone(false);
    setExportReady(false);
    setError(null);
    try {
      const result = await buildDeviceDataExport(projects, {
        progress: (done, total) =>
          setProgress(`Preparing device export: ${done}/${total} projects`),
      });
      downloadBytes(result.bytes, "accapo-device-data.tar");
      setExportReady(result.receipt.failed.length === 0 && result.receipt.completed.length === projects.length);
      setProgress(
        `${result.receipt.completed.length} projects exported; ${result.receipt.failed.length} incomplete. Read receipt.json in the download. Server data and account closure have not been requested.`,
      );
      if (result.receipt.failed.length)
        setError(
          result.receipt.failed.map((f) => `${f.name}: ${f.error}`).join("; "),
        );
    } catch {
      setError(
        "Device export failed. Your documents are kept; export projects separately from their editors.",
      );
    } finally {
      setBusy(false);
    }
  };
  const receipt = () =>
    downloadBytes(
      new TextEncoder().encode(
        JSON.stringify(
          {
            schema: "accapo.account-checklist/v1",
            createdAt: Date.now(),
            account: user?.userId ?? null,
            deviceProjects:
              projects?.map((p) => ({
                id: p.id,
                name: p.name,
                groupOwned: p.ownerGroupId !== undefined,
              })) ?? [],
            deviceBackupDownloaded: backupDone,
            sharedOwnershipReviewed: sharedReviewed,
            hostExport: "requires deployment administrator",
            hostClosure: "not requested",
            deviceRemoval: "not requested",
          },
          null,
          2,
        ),
      ),
      "accapo-account-checklist.json",
      "application/json",
    );
  return (
    <details data-testid="account-data-panel">
      <summary>Device data, export and account closure</summary>
      <p>
        Signing out keeps local documents, images, fonts, history and pending
        edits. Removing device data is a separate choice after backing up.
      </p>
      <p>
        {projects === null
          ? "Loading device inventory…"
          : `${projects.length} projects visible in this browser profile, including archived projects.`}{" "}
        This inventory does not include server-only copies or another device’s
        drafts. Open and cached drafts retained in this tab are included;
        unsaved work in other browser tabs must be exported there too.
      </p>
      <button
        type="button"
        disabled={!projects || busy}
        onClick={() => void exportDevice()}
      >
        {busy ? "Preparing export…" : "Download device projects and history"}
      </button>
      <label>
        <input
          type="checkbox"
          checked={backupDone}
          disabled={!exportReady}
          onChange={(event) => setBackupDone(event.target.checked)}
        />{" "}
        I downloaded and checked my device backup
      </label>
      <label>
        <input
          type="checkbox"
          checked={sharedReviewed}
          onChange={(event) => setSharedReviewed(event.target.checked)}
        />{" "}
        I reviewed shared/team ownership and arranged any administration
        transfer with the host
      </label>
      {user ? (
        <>
          <p>
            For this account’s server export or closure, contact this
            deployment’s administrator with the checklist below. The host must
            preview affected shared data, arrange administration transfers,
            provide the server export, and return a closure or purge receipt.
            Group-owned work and other owners’ projects are separate from
            personal data.
          </p>
          <p>
            Server export, administration transfer and account closure are not
            available directly in this app. No host request has been sent and
            closure is unconfirmed. Keep the host’s receipt to track completion;
            your identity-provider account may require separate closure.
          </p>
        </>
      ) : (
        <p>
          This deployment has no signed-in account. Device export and explicit
          project removal are available; there is no account to close here.
        </p>
      )}
      <button type="button" disabled={!projects} onClick={receipt}>
        Download checklist and device inventory
      </button>
      <p>
        To remove selected local data, return to Projects, move a project to
        trash, show archived projects, then choose Delete permanently. You can
        choose whether to remove its server copy. Other tabs may need to close
        before cleanup finishes. Nothing is removed by this checklist.
      </p>
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
