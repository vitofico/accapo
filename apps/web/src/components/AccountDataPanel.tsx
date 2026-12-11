import { useEffect, useState } from "react";
import type { Project } from "@galley/shared";
import type { AuthUser } from "../auth-gate.js";
import { loadLocalProfile } from "../local-profile.js";
import { IdbProjectStore } from "../idb-project-store.js";
import { buildDeviceDataExport } from "../account-device-data.js";
import { subscribeLiveProjectDrafts } from "../project-live-sessions.js";
import {
  accountSubjectHash,
  hostRecordStorageKey,
  parseHostAccountRecord,
  readReviewedHostRecords,
  reviewHostAccountRecord,
  hostRecordSummary,
  MAX_HOST_RECORD_BYTES,
  type HostAccountRecord,
  type ReviewedHostRecord,
} from "../account-host-receipts.js";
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
  const [subjectHash, setSubjectHash] = useState<string | null>(null);
  const [hostText, setHostText] = useState("");
  const [hostCandidate, setHostCandidate] = useState<HostAccountRecord | null>(
    null,
  );
  const [hostReviewed, setHostReviewed] = useState(false);
  const [hostHistory, setHostHistory] = useState<ReviewedHostRecord[]>([]);
  const [hostError, setHostError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setHostError(null);
    setSubjectHash(null);
    setHostCandidate(null);
    setHostHistory([]);
    setHostText("");
    setHostReviewed(false);
    if (user)
      void accountSubjectHash(user.userId)
        .then((hash) => {
          if (!alive) return;
          setSubjectHash(hash);
          try {
            setHostHistory(
              readReviewedHostRecords(
                localStorage.getItem(hostRecordStorageKey(hash)),
                hash,
              ),
            );
          } catch {
            setHostError(
              "Host records can be reviewed for this visit, but device storage is unavailable.",
            );
          }
        })
        .catch(() => {
          if (alive)
            setHostError(
              "Could not bind host records to this account. No record can be tracked yet.",
            );
        });
    return () => {
      alive = false;
    };
  }, [user?.userId]);
  const previewHostRecord = (text: string) => {
    setHostCandidate(null);
    setHostReviewed(false);
    setHostError(null);
    if (!subjectHash) {
      setHostError(
        "Wait for account identity verification before reviewing a record.",
      );
      return;
    }
    try {
      setHostCandidate(parseHostAccountRecord(text, subjectHash));
    } catch (error) {
      setHostError(
        error instanceof Error ? error.message : "Invalid host record",
      );
    }
  };
  const trackHostRecord = () => {
    if (!hostCandidate || !subjectHash || !hostReviewed) return;
    try {
      const history = reviewHostAccountRecord(
        hostHistory,
        hostCandidate,
        subjectHash,
      );
      // Persist before acknowledging durable local tracking.
      localStorage.setItem(
        hostRecordStorageKey(subjectHash),
        JSON.stringify(history),
      );
      setHostHistory(history);
      setHostCandidate(null);
      setHostText("");
      setHostReviewed(false);
      setHostError(null);
    } catch (error) {
      setHostError(
        error instanceof Error
          ? error.message
          : "Could not retain this host record. Download a copy and retry.",
      );
    }
  };
  const downloadHostHistory = () =>
    downloadBytes(
      new TextEncoder().encode(
        JSON.stringify(
          {
            schema: "accapo.reviewed-host-records/v1",
            subjectHash,
            records: hostHistory,
            authenticity:
              "host-supplied; locally reviewed; not independently authenticated",
            downloadedAt: Date.now(),
          },
          null,
          2,
        ),
      ),
      "accapo-host-records.json",
      "application/json",
    );
  useEffect(
    () =>
      subscribeLiveProjectDrafts(() => {
        setBackupDone(false);
        setExportReady(false);
      }),
    [],
  );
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
      setExportReady(
        result.receipt.failed.length === 0 &&
          result.receipt.completed.length === projects.length,
      );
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
            hostClosure:
              "No request sent by this app; see locally reviewed host records",
            hostSubjectHash: subjectHash,
            reviewedHostRecords: hostHistory,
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
            Server export, administration transfer and account closure require
            the host. This app sends no lifecycle requests. You can review and
            track records your host supplies below; these are host-reported and
            are not independently authenticated. Your identity-provider account
            may require separate closure.
          </p>
          <fieldset data-testid="account-host-records">
            <legend>Track a host preflight or closure receipt</legend>
            <p>
              Ask the administrator to run the existing account preflight and
              return its shared-data and team-transfer list. Resolve those
              transfers with the host, request a complete server export, then
              ask for closure and purge receipts using one stable operation ID.
              A closed receipt does not confirm purge.
            </p>
            <p>
              This deployment has no Teams administration screen. Ask its
              administrator to arrange ownership or sole-administrator transfers
              before closure.
            </p>
            <p>
              Account subject SHA-256:{" "}
              <code>{subjectHash ?? "Preparing account binding…"}</code>. A
              matching hash binds the record to this identity; it does not prove
              who issued it. Never paste service credentials.
            </p>
            <label>
              Host preflight or receipt JSON
              <textarea
                aria-label="Host preflight or receipt JSON"
                value={hostText}
                maxLength={MAX_HOST_RECORD_BYTES}
                onChange={(event) => {
                  setHostText(event.target.value);
                  setHostCandidate(null);
                  setHostReviewed(false);
                }}
              />
            </label>
            <button
              type="button"
              disabled={!subjectHash || !hostText.trim()}
              onClick={() => previewHostRecord(hostText)}
            >
              Preview host record
            </button>
            <label>
              Import host JSON record
              <input
                aria-label="Import host JSON record"
                type="file"
                accept="application/json,.json"
                disabled={!subjectHash}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  if (file.size > MAX_HOST_RECORD_BYTES) {
                    setHostError("Host record exceeds 64 KiB");
                    return;
                  }
                  void file
                    .text()
                    .then((text) => {
                      setHostText(text);
                      previewHostRecord(text);
                    })
                    .catch(() =>
                      setHostError("Could not read the host record file."),
                    );
                }}
              />
            </label>
            {hostCandidate && (
              <div role="group" aria-label="Review host record">
                <p>{hostRecordSummary(hostCandidate)}</p>
                {hostCandidate.kind === "preflight" && (
                  <>
                    <p>
                      Shared personal items:{" "}
                      {hostCandidate.shared.join(", ") || "None reported"}.
                    </p>
                    <p>
                      Teams requiring transfer:{" "}
                      {hostCandidate.transferGroups.join(", ") ||
                        "None reported"}
                      .
                    </p>
                  </>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={hostReviewed}
                    onChange={(event) => setHostReviewed(event.target.checked)}
                  />
                  I checked this record and its operation with my host; retain
                  it as a locally reviewed report
                </label>
                <button
                  type="button"
                  disabled={!hostReviewed}
                  onClick={trackHostRecord}
                >
                  Track reviewed host record
                </button>
              </div>
            )}
            {hostHistory.length > 0 && (
              <>
                <ol aria-label="Locally reviewed host timeline">
                  {hostHistory.map((entry, index) => (
                    <li key={`${entry.reviewedAt}-${index}`}>
                      {hostRecordSummary(entry.record)} Locally reviewed{" "}
                      {new Date(entry.reviewedAt).toLocaleString()}. This is not
                      a live server check.
                    </li>
                  ))}
                </ol>
                <button type="button" onClick={downloadHostHistory}>
                  Download reviewed host records
                </button>
                <p>
                  Keep this download before signing out or closure. A closed
                  account may no longer be able to reopen account settings.
                  Device drafts are not removed by host receipts.
                </p>
              </>
            )}
            {hostError && <p role="alert">{hostError}</p>}
          </fieldset>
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
