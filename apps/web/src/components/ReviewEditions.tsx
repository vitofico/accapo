import { useEffect, useRef, useState } from "react";
import type { Version } from "@galley/shared";
import {
  reviewerCompleteness,
  type Workbench,
  type WorkbenchFile,
} from "../document-workbench.js";
import { downloadBytes } from "../download.js";
import {
  datasetImpact,
  evidenceCandidate,
  evidenceEdition,
  maxPdfBytes,
  pdfDigest,
  type ResolveAnchor,
} from "../review-evidence.js";
import { renderRevision, type RevisionHistory } from "../revision-render.js";
import { revisionResponse } from "../revision-links.js";
import "./review-editions.css";

type Content = {
  data: Workbench;
  files: WorkbenchFile[];
  resolve: ResolveAnchor | undefined;
};
type Props = Content & {
  history: RevisionHistory | undefined;
  jump: ((fileId: string, offset: number) => void) | undefined;
  review: (id: string) => void;
};

function Impacts({ data, files, resolve, jump, review }: Props) {
  const rows = datasetImpact(data, files, resolve);
  return (
    <>
      <p>
        {rows.filter((row) => row.status === "Value changed").length} changed
        values across {rows.length} links. Review each refresh in Living
        numbers.
      </p>
      {rows.map(({ binding, status, value, range, evidence, reviews }) => (
        <article key={binding.id}>
          <strong>
            {binding.name} · {status}
          </strong>
          <p>
            {binding.sourcePath} · {binding.selector} · {binding.value}
            {value !== undefined && value !== binding.value && " → " + value}
          </p>
          <p>
            {binding.targetPath} ·{" "}
            {range
              ? binding.passage
              : "Missing or ambiguous passage · relink before refresh"}
          </p>
          {range && jump && (
            <button
              type="button"
              onClick={() => jump(range.fileId, range.from)}
            >
              Go to prose
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              document.getElementById("binding-" + binding.id)?.focus()
            }
          >
            Review link
          </button>
          {evidence.map((id, i) => (
            <button
              type="button"
              key={id}
              onClick={() => document.getElementById("evidence-" + id)?.focus()}
            >
              Evidence {i + 1}
            </button>
          ))}
          {reviews.map((id, i) => (
            <button type="button" key={id} onClick={() => review(id)}>
              Open review {i + 1}
            </button>
          ))}
        </article>
      ))}
    </>
  );
}

type Approval = NonNullable<ReturnType<typeof evidenceCandidate>>;
function Edition({ data, files, resolve }: Content) {
  const [approvals, setApprovals] = useState(new Map<string, Approval>());
  const [digest, setDigest] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const candidates = data.evidence
    .map((item) => evidenceCandidate(item, files, resolve))
    .filter((c) => c !== null);
  const checked = (item: Approval) =>
    JSON.stringify(approvals.get(item.id)) === JSON.stringify(item);
  const approved = candidates.filter(checked);
  return (
    <fieldset disabled={busy}>
      <legend>Public evidence edition</legend>
      <p>
        Select the final PDF to record its digest locally. Confirm that each
        selected quotation, claim and path may be published. Notes and full
        source files stay out of the HTML.
      </p>
      <label>
        PDF to accompany
        <input
          type="file"
          accept=".pdf"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            setDigest("");
            setMessage("");
            setApprovals(new Map());
            if (!file) return;
            if (file.size > maxPdfBytes) {
              setMessage("Choose a PDF up to 64 MiB.");
              return;
            }
            setBusy(true);
            try {
              setDigest(
                await pdfDigest(new Uint8Array(await file.arrayBuffer())),
              );
            } catch {
              setMessage("Could not read the PDF. Choose a PDF up to 64 MiB.");
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      {digest && <p>SHA-256 {digest}</p>}
      <p>
        {candidates.length} eligible of {data.evidence.length}. Only reviewed,
        current, uniquely located excerpts can be included.
      </p>
      {candidates.map((c) => (
        <label key={c.id}>
          <input
            type="checkbox"
            checked={checked(c)}
            disabled={!digest}
            onChange={(event) => {
              const next = new Map(approved.map((a) => [a.id, a]));
              if (event.target.checked) next.set(c.id, c);
              else next.delete(c.id);
              setApprovals(next);
            }}
          />
          Approve public release of {c.target} line {c.targetLine} “{c.claim}”
          and {c.path} line {c.line} “{c.excerpt}”
        </label>
      ))}
      <button
        type="button"
        disabled={!digest || !approved.length}
        onClick={async () => {
          setBusy(true);
          try {
            const html = await evidenceEdition(
              digest,
              data,
              files,
              new Map(approved.map((a) => [a.id, a])),
              resolve,
            );
            downloadBytes(
              new TextEncoder().encode(html),
              "evidence.html",
              "text/html;charset=utf-8",
            );
            setMessage("Evidence edition prepared for download.");
          } catch {
            setMessage(
              "Could not export. Check the source links and approvals again.",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        Download public evidence HTML ({approved.length})
      </button>
      <p role="status">{message}</p>
    </fieldset>
  );
}

function Letter({
  data,
  history,
}: {
  data: Workbench;
  history: RevisionHistory;
}) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [earlier, setEarlier] = useState("");
  const [later, setLater] = useState("");
  const [excerpts, setExcerpts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<{ text: string; input: string }>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const { complete, unanswered } = reviewerCompleteness(data.reviews);
  const input = JSON.stringify([earlier, later, excerpts, complete]);
  const letter = preview?.input === input ? preview.text : "";
  async function load() {
    setBusy(true);
    setPreview(undefined);
    setMessage("");
    setEarlier("");
    setLater("");
    setVersions([]);
    try {
      const records = (
        await history.store.listVersions(history.projectId)
      ).filter((v) => v.projectId === history.projectId && v.name.trim());
      setVersions(records);
      if (records.length < 2)
        setMessage("Save two named versions in History first.");
    } catch {
      setMessage("Could not list versions. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function compare() {
    const old = versions.find((v) => v.id === earlier),
      next = versions.find((v) => v.id === later);
    if (!old || !next || old.id === next.id) return;
    const run = new AbortController();
    controller.current = run;
    setBusy(true);
    setMessage("Checking both versions…");
    setPreview(undefined);
    try {
      const a = await renderRevision(history, old, run.signal);
      if (run.signal.aborted) return;
      const b = await renderRevision(history, next, run.signal);
      if (run.signal.aborted) return;
      setPreview({ text: revisionResponse(complete, a, b, excerpts), input });
      setMessage("");
    } catch {
      setMessage(
        "Could not compare these versions. Check their files and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy}>
      <legend>Response letter with revision locations</legend>
      <p>
        Compare saved Typst sources. Includes {complete.length} completed
        responses and version names, omits {unanswered.length} unfinished
        responses and internal comments. Review before sharing.
      </p>
      <button type="button" onClick={load}>
        Load named versions
      </button>
      {versions.length >= 2 && (
        <>
          {(["Earlier", "Later"] as const).map((label) => (
            <label key={label}>
              {label} version
              <select
                value={label === "Earlier" ? earlier : later}
                onChange={(event) =>
                  (label === "Earlier" ? setEarlier : setLater)(
                    event.target.value,
                  )
                }
              >
                <option value="">Choose a version</option>
                {versions.map((v, index) => (
                  <option key={v.id} value={v.id}>
                    {index + 1}. {v.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={excerpts}
              onChange={(event) => setExcerpts(event.target.checked)}
            />
            Include before and after quotations for unique matches
          </label>
          <button
            type="button"
            disabled={
              !earlier || !later || earlier === later || !complete.length
            }
            onClick={compare}
          >
            Preview response letter
          </button>
        </>
      )}
      {letter && (
        <>
          <pre>{letter}</pre>
          <button
            type="button"
            onClick={() =>
              downloadBytes(
                new TextEncoder().encode(letter),
                "response-letter.txt",
                "text/plain;charset=utf-8",
              )
            }
          >
            Download this response letter
          </button>
        </>
      )}
      <p role="status">{message}</p>
    </fieldset>
  );
}

export default function ReviewEditions(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <div className="review-editions">
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>Dataset impact ({props.data.bindings.length} links)</summary>
        {open && <Impacts {...props} />}
      </details>
      <Edition {...props} />
      {props.history && <Letter data={props.data} history={props.history} />}
    </div>
  );
}
