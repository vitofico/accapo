import { useState, useEffect, type MutableRefObject } from "react";
import type { SyncDestinationKind } from "../sync-destination.js";
import type { PushReview } from "../git-review.js";
import type { GitSyncFetchOutcome } from "../git-sync-types.js";
import { ui } from "../ui-locale.js";

/**
 * Configured destination card — the steady state once a project has a
 * destination. Renders a read-only summary of WHERE it syncs (icon, repo/URL,
 * branch, identity) and the two transport-agnostic actions Push / Fetch, plus a
 * "Change" affordance back to the chooser. The card is purely presentational
 * over the host's injected `onPush`/`onFetch` — it knows nothing about REST vs
 * smart-HTTP; the host dispatches by kind. Fetch is Accept-gated by the host
 * (candidate only), never auto-applied.
 */
export interface ConfiguredSummary {
  kind: SyncDestinationKind;
  /** GitHub: "owner/name". Generic: the (userinfo-stripped) URL. */
  primary: string;
  /** The branch / ref. */
  branch: string;
  /** GitHub only: the connected login. */
  identity?: string;
}

export interface ConfiguredDestinationProps {
  summary: ConfiguredSummary;
  onPush: (signal: AbortSignal) => Promise<PushReview>;
  onFetch: (signal: AbortSignal) => Promise<GitSyncFetchOutcome>;
  isCurrent?: () => boolean;
  refreshChanged?: () => void;
  /** Return to the destination chooser. The saved destination stays until another is saved. */
  onChange: () => void;
  setStatus: (status: { ok: boolean; text: string } | null) => void;
  /** Holds the running push or fetch, which leaving this step aborts. */
  active: MutableRefObject<AbortController | null>;
}

type FileStatus = keyof PlannedPush["comparison"]["summary"];
type PlannedPush = Extract<PushReview,{ok:true}>;

/** What a push would change, with the files it would delete first. */
function changedFiles({comparison}: PlannedPush) {
  const changed = comparison.files.filter(file => file.status !== "unchanged");
  return [
    ...changed.filter(file => file.status === "removed"),
    ...changed.filter(file => file.status !== "removed"),
  ];
}

export function ConfiguredDestination({
  summary,
  isCurrent = () => true,
  refreshChanged = () => {},
  onPush,
  onFetch,
  onChange,
  setStatus,
  active,
}: ConfiguredDestinationProps) {
  const [busy, setBusy] = useState<null | "push" | "fetch">(null);

  const [review, setReview] = useState<PlannedPush | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const start = () => {
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 120_000);
    return {signal:controller.signal, finish:() => {clearTimeout(timer);active.current = null;}};
  };
  const push = async () => {
    if (busy) return;
    if (!isCurrent()) { setReview(null); refreshChanged(); return; }
    const op = start();
    setBusy("push");
    setStatus(null);
    try {
      if (!review) {
        const plan = await onPush(op.signal);
        if (op.signal.aborted) throw new Error("Review cancelled or timed out.");
        if (!isCurrent()) { refreshChanged(); return; }
        if (!plan.ok) setStatus({ok:false,text:plan.error});
        else if (changedFiles(plan).length === 0)
          setStatus({ok:true,text:ui("The branch already matches this project. Nothing to push.")});
        else setReview(plan);
        return;
      }
      setReview(null);
      const r = await review.publish(op.signal);
      setStatus(
        r.ok
          ? { ok: true, text: `Pushed. Commit ${r.oid?.slice(0, 10) ?? ""}.` }
          : { ok: false, text: (r.error ?? "Push failed.") + (r.unconfirmed ? " Publication unconfirmed. Fetch to verify the branch before retrying." : "") },
      );
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      op.finish();
      setBusy(null);
    }
  };

  const fetchRemote = async () => {
    if (busy) return;
    if (!isCurrent()) { setReview(null); refreshChanged(); return; }
    const op = start();
    setReview(null);
    setBusy("fetch");
    setStatus(null);
    try {
      const r = await onFetch(op.signal);
      if (op.signal.aborted) throw new Error("Fetch cancelled or timed out.");
      if (!r.ok) {
        setStatus({ ok: false, text: r.error ?? "Fetch failed." });
      } else if (r.hasCandidate === false) {
        setStatus({ ok: true, text: "Nothing to import — the remote ref is empty." });
      } else {
        setStatus({ ok: true, text: "Fetched. Review the changes to import them." });
      }
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      op.finish();
      setBusy(null);
    }
  };

  const isGithub = summary.kind === "github";

  return (
    <div className="git-dest-configured" data-testid="git-dest-configured" data-kind={summary.kind}>
      <div className="git-dest-summary">
        <span
          className={`git-dest-summary-icon${isGithub ? " git-dest-summary-icon--github" : ""}`}
          aria-hidden="true"
        >
          {isGithub ? <GithubMark /> : <GitMark />}
        </span>
        <div className="git-dest-summary-text">
          <span className="git-dest-summary-kind">
            {isGithub ? "GitHub" : "Git remote"}
          </span>
          <span className="git-dest-summary-repo" data-testid="git-dest-summary-repo">
            {summary.primary}
          </span>
          <span className="git-dest-summary-meta">
            <span data-testid="git-dest-summary-branch">branch {summary.branch}</span>
            {summary.identity ? (
              <>
                {" · "}
                <span data-testid="git-dest-summary-identity">{summary.identity}</span>
              </>
            ) : null}
          </span>
        </div>
        <button
          type="button"
          className="authoring-tertiary"
          data-testid="git-dest-change"
          disabled={busy !== null}
          onClick={onChange}
        >
          Change
        </button>
      </div>

      {review && <section aria-label="Review push" data-testid="git-push-review">
        <p>Publish to <strong>{summary.primary} · {summary.branch}</strong> {summary.identity && `as ${summary.identity}`}</p>
        <p>This snapshot replaces the entire branch. Files marked removed will disappear from its latest version. To keep unrelated files, change the destination to a dedicated branch.</p>
        <p data-testid="git-push-counts">{ui("{modified} modified, {added} added, {removed} removed, {unchanged} unchanged")
          .replace(/\{(\w+)\}/g, (_, status: FileStatus) => String(review.comparison.summary[status]))}</p>
        <ul style={{maxHeight:"30vh",overflow:"auto"}}>
          {changedFiles(review).map(file=><li key={file.path}><strong>{file.status}</strong> <code>{file.path}</code></li>)}
        </ul>
        <button type="button" onClick={()=>setReview(null)}>Cancel push</button>
      </section>}
      <div className="authoring-actions git-sync-sync-actions">
        {busy && <button type="button" onClick={()=>active.current?.abort()}>Cancel operation</button>}
        <button
          type="button"
          className="authoring-primary"
          data-testid={review ? "git-push-confirm" : "git-sync-push"}
          disabled={busy !== null}
          onClick={() => void push()}
        >
          {busy === "push" ? "Working…" : review ? "Publish reviewed snapshot" : "Review push →"}
        </button>
        <button
          type="button"
          className="authoring-secondary"
          data-testid="git-sync-fetch"
          disabled={busy !== null}
          onClick={() => void fetchRemote()}
        >
          {busy === "fetch" ? "Fetching…" : "← Fetch"}
        </button>
      </div>

      <p className="git-sync-disclosure" data-testid="git-sync-disclosure">
        {isGithub
          ? "Pushes and fetches go directly from your browser to api.github.com — never to any Accapo server. Fetch brings in a reviewable copy; nothing is applied until you accept it."
          : "Pushes and fetches go directly from your browser to the git remote — never to any Accapo server. Fetch brings in a reviewable copy; nothing is applied until you accept it."}
      </p>
    </div>
  );
}

/** GitHub Octocat-style glyph (inline, matching the chooser). */
function GithubMark() {
  return (
    <svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor" role="img">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/** A generic git-branch glyph (matching the chooser). */
function GitMark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" role="img">
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="18" cy="9" r="2.5" />
      <path d="M6 8.5v7" />
      <path d="M18 11.5c0 3-3 4.5-6 4.5" />
    </svg>
  );
}
