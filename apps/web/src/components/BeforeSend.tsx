import {SaveTemplate} from "./TemplateShelf.js";
import {VenueProfiles} from "./VenueProfiles.js";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SubmissionProfile } from "@galley/shared";
import { renderPreflight,editorialMarkers } from "../render-preflight.js";
import { emptyWorkbench, readWorkbench } from "../document-workbench.js";
import {
  DEFAULT_SUBMISSION_PROFILE,
  type PdfInspection,
} from "../pdf-submission.js";
import { inspectPdfInWorker } from "../pdf-inspect-client.js";
import { downloadBytes } from "../download.js";

export function BeforeSend({
  projectInput=null,journalStyle,
  source,files=[],onJump,
  fresh,
  pageCount,
  pages,
  exportStem,
  onExport,
  metadataText = "",
  onSaveProfile,
  onExportBytes,
  inputRevision = "",
  canMutate = true,
}: {
  projectInput?: import("@galley/shared").ProjectInput | null;
  journalStyle?: import("../demo/journal-format.js").JournalStyle | undefined;
  source: string;
  files?:{fileId:string;path:string;text:string}[];
  onJump?:(fileId:string,offset:number)=>void;
  fresh: boolean;
  pageCount: number | null;
  pages?: { widthPt: number; heightPt: number }[] | undefined;
  /** Start of the downloaded PDF's name. */
  exportStem: string;
  onExport: () => void;
  metadataText?: string;
  onSaveProfile?: (next: string, expected: string) => boolean;
  onExportBytes?: () => Promise<Uint8Array | null>;
  inputRevision?: string;
  canMutate?: boolean;
}) {
  const stored = useMemo(() => {
    try {
      return {
        data: metadataText ? readWorkbench(metadataText) : emptyWorkbench(),
        valid: true,
      };
    } catch {
      return { data: emptyWorkbench(), valid: false };
    }
  }, [metadataText]);
  const saved = stored.data.submissionProfile ?? DEFAULT_SUBMISSION_PROFILE;
  const savedKey = JSON.stringify(saved);
  const [profile, setProfile] = useState<SubmissionProfile>(saved);
  useEffect(() => {
    setProfile(JSON.parse(savedKey) as SubmissionProfile);
  }, [savedKey]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState<{ key: string; result: PdfInspection } | null>(
    null,
  );
  const [anonymous,setAnonymous]=useState(false);
  const markerFiles=useMemo(()=>files.map(f=>({...f,markers:editorialMarkers(f.text)})).filter(f=>f.markers.length),[files]);
  const revision = `${anonymous}/${inputRevision}\0${JSON.stringify(profile)}`;
  const latest = useRef(revision);
  latest.current = revision;
  const checks = renderPreflight({
    source,
    ...(files.length ? { markerCount: markerFiles.reduce((sum, f) => sum + f.markers.length, 0) } : {}),
    fresh,
    pageCount,
    pages,
    maxPages: profile.maxPages,
    paper: profile.paper,
  });
  const save = () => {
    if (!stored.valid || !canMutate || !onSaveProfile) return;
    const next = JSON.stringify(
      { ...stored.data, submissionProfile: profile },
      null,
      2,
    );
    setMessage(
      onSaveProfile(next, metadataText)
        ? "Submission profile saved in this project."
        : "Project records changed; review and save again.",
    );
  };
  const inspect = async () => {
    if (busy || !onExportBytes) return;
    setBusy(true);
    setMessage("");
    const key = revision;
    try {
      const bytes = await onExportBytes();
      if (!bytes) throw Error("No current PDF is available to inspect.");
      const result = await inspectPdfInWorker(bytes, profile,anonymous);
      if (latest.current !== key)
        throw Error(
          "The document or profile changed during inspection. Export again to check the current revision.",
        );
      setPdf({ key, result });
      downloadBytes(bytes, `${exportStem}.pdf`, "application/pdf");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "PDF inspection failed.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <details id="writing-preflight" data-testid="before-send">
      <summary>Before you send</summary>
      <p>
        Save submission requirements with this project. Preview checks are
        advisory; inspect the actual exported PDF separately.
      </p>
      {canMutate && projectInput && <SaveTemplate source={projectInput}/>}
      <VenueProfiles profile={profile} apply={setProfile} input={projectInput} style={journalStyle} revision={inputRevision}/>
      {!stored.valid && (
        <p role="alert">
          Project workbench records are invalid. Repair them before saving a
          profile.
        </p>
      )}
      <label>
        Maximum pages{" "}
        <input
          aria-label="Maximum pages"
          type="number"
          min="1"
          max="10000"
          value={profile.maxPages}
          onChange={(e) =>
            setProfile({
              ...profile,
              maxPages: Math.max(
                1,
                Math.min(10000, Number(e.target.value) || 1),
              ),
            })
          }
        />
      </label>
      <label>
        Paper size{" "}
        <select
          aria-label="Paper size"
          value={profile.paper}
          onChange={(e) =>
            setProfile({
              ...profile,
              paper: e.target.value as SubmissionProfile["paper"],
            })
          }
        >
          <option value="any">No paper requirement</option>
          <option value="a4">A4 portrait</option>
          <option value="letter">Letter portrait</option>
        </select>
      </label>
      <label>
        Maximum PDF size (MiB){" "}
        <input
          aria-label="Maximum PDF size (MiB)"
          type="number"
          min="1"
          max="64"
          value={profile.maxBytes / 1048576}
          onChange={(e) =>
            setProfile({
              ...profile,
              maxBytes: Math.round(
                Math.max(1, Math.min(64, Number(e.target.value) || 1)) *
                  1048576,
              ),
            })
          }
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={profile.requireEmbeddedFonts}
          onChange={(e) =>
            setProfile({ ...profile, requireEmbeddedFonts: e.target.checked })
          }
        />{" "}
        Require embedded font streams
      </label>
      {onSaveProfile && (
        <button onClick={save} disabled={!stored.valid || !canMutate}>
          Save submission profile
        </button>
      )}
      <ul>
        {checks.map((check) => (
          <li key={check.name}>
            <strong>
              {check.status}: {check.name}
            </strong>{" "}
            — {check.detail}
          </li>
        ))}
      </ul>
      {[true,false].map(isManuscript=>{
        const group=markerFiles.filter(f=>/\.typ$/i.test(f.path)===isManuscript);
        return group.length?<details key={String(isManuscript)}><summary>{isManuscript?"Manuscript":"Supporting files"} · editorial markers</summary>
          {group.map(f=><div key={f.fileId}><strong>{f.path}</strong>
            {f.markers.map(m=><button type="button" key={m.from} onClick={()=>onJump?.(f.fileId,m.from)}>{m.text} · line {m.line}</button>)}
          </div>)}</details>:null;
      })}
      <label><input type="checkbox" checked={anonymous} onChange={e=>setAnonymous(e.target.checked)}/> Check PDF Author for blind review (this session only)</label>
      <button onClick={onExport}>Export PDF</button>
      {onExportBytes && (
        <button disabled={busy} onClick={() => void inspect()}>
          {busy ? "Inspecting PDF…" : "Inspect and download PDF"}
        </button>
      )}
      {message && <p role="status">{message}</p>}
      {pdf && pdf.key !== revision && (
        <p>PDF inspection is stale. Inspect the current revision again.</p>
      )}
      {pdf && pdf.key === revision && (
        <ul aria-label="Exported PDF checks">
          {pdf.result.checks.map((check) => (
            <li key={check.name}>
              <strong>
                {check.status}: {check.name}
              </strong>{" "}
              — {check.detail}
              {check.pages?.length ? ` Pages: ${check.pages.join(", ")}.` : ""}
            </li>
          ))}
        </ul>
      )}
      <p>
        These checks do not certify accessibility, PDF/A, PDF/UA, glyph coverage
        or every publisher rule.
      </p>
    </details>
  );
}
