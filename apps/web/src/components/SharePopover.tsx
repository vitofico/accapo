/**
 * `SharePopover` (#19.3, spec §2/§7) — the Share button plus its popover. The
 * always-visible share island below the pills goes away; its entire function
 * (the join-link UI) moves in here, joined by "who's in the room" (the
 * presence dots + count, moved out of the brand pill).
 *
 * Testid contract: `share-button` stays on the trigger; `share-bar`,
 * `share-link`, `copy-share-link` and `presence` keep living INSIDE the
 * popover, so the e2e suite's assertions only gain an "open the popover"
 * step where they previously read the island directly.
 *
 * Opening the panel reveals the access controls. A separate action explicitly
 * starts sharing the project. A joiner sees their own invitation.
 *
 * A11y: trigger has `aria-haspopup="dialog"`/`aria-expanded`; the popover is
 * a named non-modal dialog; Escape closes and refocuses the trigger; outside
 * pointerdown closes without stealing focus.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { endpointDestination } from "@galley/agent";
import { currentRoute } from "../router.js";
import { MAX_DISPLAY_NAME_LENGTH } from "../local-profile.js";
import { ui } from "../ui-locale.js";
import type { Presence } from "@galley/collab";
import {
  configuredSyncUrlOverride,
  resolveSyncUrl,
  type ShareRole,
} from "../share.js";
import {
  peerDisplayName,
  peerRoleLabel,
  presenceSummary,
  SHARE_UNREACHABLE_MESSAGE,
  type RosterPeer,
  type ShareConnectPhase,
} from "./share-popover.js";
import { useDismissable, type DismissReason } from "./use-dismissable.js";
import { Notice } from "./Notice.js";
import "./rail-and-pills.css";

/** A peer's cursor color from its awareness `user` field (presence dots). */
function peerColor(presence: Presence): string {
  const user = (presence as { user?: { color?: string } }).user;
  return user?.color ?? "#9a9082";
}

export interface SharePopoverProps {
  /** Whether the session is live-connected to a sync room. */
  connected: boolean;
  /** Actual relay URL when supplied by the host; otherwise use the deployment default. */
  relayUrl?: string;
  /**
   * H8: how far along the host's freshly minted room is. "connecting" presents a
   * calm progress line instead of a copyable link that points at a room nobody
   * is serving; "unreachable" means the first handshake never landed inside
   * {@link SHARE_CONNECT_TIMEOUT_MS} and says so rather than spinning forever.
   * Absent → "idle", the historical behavior (link shown as soon as it's
   * minted). Host-only.
   */
  connectPhase?: ShareConnectPhase;
  /** The minted join link (sharer side), possibly relative. Null until minted. */
  shareLink: string | null;
  /** A share failure to surface (#19.4, spec §8) — shown as an error Notice. */
  error?: string | null;
  /** Live peers (incl. self) from the connection's awareness, each tagged with
   *  its clientID + an `isYou` flag (L7) so the local row reads "(you)". */
  peers: readonly RosterPeer<Presence>[];
  /**
   * C2: the link is reconnecting, so the roster is STALE (peers seen before the
   * drop may already be gone). Dims the presence list to signal "not live right
   * now" without ripping rows out mid-reconnect. Absent/false → normal.
   */
  stalePresence?: boolean;
  /** Whether the last copy attempt succeeded (host-owned, like the island era). */
  copied: boolean;
  /**
   * Copy the absolute link to the clipboard (host-owned handler). Resolves to
   * `false` when the copy failed (clipboard rejected / unavailable) so the
   * popover can fall back to focus+selecting the link for a manual ⌘C (M5).
   */
  onCopy: () => Promise<boolean> | void;
  onShare?: () => void;
  startLabel?: string;
  onUnshare?: () => Promise<boolean>;
  managed?: boolean;
  actionPending?: "check" | "start" | "stop" | null;
  onExportPdf?: () => void;
  /**
   * The access level the NEXT-built share link grants (B19-sharing-roles).
   * Controlled by the host so the minted link + presence agree. Absent → the
   * role chooser is hidden (the historical editor-only Share UI).
   */
  role?: ShareRole;
  /** Change the access level for the link being built (B19-sharing-roles). */
  onRoleChange?: (role: ShareRole) => void;
  /**
   * The host's current display name (the local profile's, the name collaborators
   * see in the roster + on cursors). Absent/empty → collaborators see "Editor".
   */
  displayName?: string;
  /**
   * Commit a display name from inside the popover (host only). Wiring this prop
   * surfaces the "You appear as…" identity row — so a host names themselves at
   * the moment of sharing instead of leaving the generic "Editor" and only
   * finding the fix buried in Settings. Absent → the row is hidden (e.g. a joiner
   * visiting someone else's room, who was already prompted on the way in).
   * Returns whether this browser stored the name; the live session shows it anyway.
   */
  onSetDisplayName?: (name: string) => boolean;
}

export function SharePopover({
  connected,
  relayUrl,
  connectPhase,
  shareLink,
  error,
  peers,
  stalePresence,
  copied,
  onCopy,
  onShare,
  startLabel = "Create link",
  onUnshare,
  managed,
  actionPending,
  onExportPdf,
  role,
  onRoleChange,
  displayName,
  onSetDisplayName,
}: SharePopoverProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    // The Projects command opens only the controls. Creating a link remains
    // an explicit editor action. Consume the intent on this history entry.
    const route = currentRoute();
    const state = window.history.state;
    if (route.kind !== "project" || state?.accapoShareProject !== route.id)
      return;
    const { accapoShareProject: _, ...rest } = state;
    window.history.replaceState(rest, "");
    triggerRef.current?.focus();
    setOpen(true);
  }, []);
  // The identity-row draft (host only). Seeded from the saved name; a ref tracks
  // the last seed so reopening the popover with an externally-changed name
  // refreshes the field without clobbering an in-progress edit.
  const [nameDraft, setNameDraft] = useState(displayName ?? "");
  const seededName = useRef(displayName ?? "");
  if (seededName.current !== (displayName ?? "")) {
    seededName.current = displayName ?? "";
    setNameDraft(displayName ?? "");
  }
  const [nameSaved, setNameSaved] = useState<boolean | null>(null);
  const saveName = () => {
    if (nameDraft.trim()) setNameSaved(onSetDisplayName?.(nameDraft.trim()) ?? null);
  };
  const rootRef = useRef<HTMLDivElement | null>(null);
  // M5: when a copy fails, focus the link input (its onFocus selects it) so the
  // user can ⌘C manually instead of getting no feedback at all.
  const linkInputRef = useRef<HTMLInputElement | null>(null);
  const handleCopy = useCallback(() => {
    void Promise.resolve(onCopy()).then((ok) => {
      if (ok === false) linkInputRef.current?.focus();
    });
  }, [onCopy]);

  // M7: a host who hasn't named themselves shares as the generic "Editor" — and
  // the identity row is easy to miss. When the popover opens for a host (the row
  // is present) with no name yet, focus the name field ONCE so they're nudged to
  // introduce themselves BEFORE handing out the link. Host-with-a-name keeps the
  // old behavior (no focus steal — the link is their next action). The once-per-
  // open guard means the user can freely click away (no focus trap) even though
  // `onSetDisplayName` isn't a stable reference.
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const autofocusedName = useRef(false);
  useEffect(() => {
    if (!open) {
      autofocusedName.current = false;
      return;
    }
    if (autofocusedName.current) return;
    if (onSetDisplayName && !(displayName ?? "").trim()) {
      autofocusedName.current = true;
      nameInputRef.current?.focus();
    }
  }, [open, onSetDisplayName, displayName]);

  const close = useCallback((reason: DismissReason | "action") => {
    setOpen(false);
    if (reason === "escape") triggerRef.current?.focus();
  }, []);
  useDismissable(open, rootRef, close);

  const link =
    shareLink && typeof window !== "undefined"
      ? new URL(shareLink, window.location.origin).toString()
      : shareLink;
  const relay = endpointDestination(
    relayUrl ??
      (typeof window === "undefined"
        ? ""
        : resolveSyncUrl(configuredSyncUrlOverride(), window.location)),
    ["ws:", "wss:"],
  );

  const linkShown =
    Boolean(link) &&
    actionPending !== "check" &&
    actionPending !== "start" &&
    connectPhase !== "connecting" &&
    connectPhase !== "unreachable";

  return (
    <div className="share-popover-wrap" ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className="pill-btn"
        data-testid="share-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          connected
            ? "This project is shared — the join link and who's in the room"
            : "Share for live collaboration"
        }
        aria-label={
          connected
            ? ui("Shared, open live collaboration")
            : ui("Share for live collaboration")
        }
        onClick={() => {
          if (open) {
            close("action");
            return;
          }
          setOpen(true);
        }}
      >
        {ui(connected ? "Shared" : "Share")}
      </button>
      {open && (
        <div
          className="ui-popover share-popover"
          role="dialog"
          aria-label="Share"
          data-testid="share-popover"
        >
          <p className="share-disclosure" data-testid="share-disclosure">
            Live sharing sends the project’s source, assets, presence, comments,
            instructions, and recoverable deleted files to the collaboration relay
            {relay.host
              ? ` (${relay.host})`
              : " (destination unavailable, check the deployment settings)"}
            . Collaborators can keep copies they already received.
          </p>
          {(onShare || onUnshare) && (
            <p className="share-permission-note" data-testid="share-permission-note">
              {managed
                ? "Collaborators sign in to Accapo before joining in their browser."
                : "Anyone with a live link can edit."}
            </p>
          )}
          {/* Identity first: name yourself BEFORE handing out the link, so
              collaborators never see the generic "Editor" in the roster / on your
              cursor. Host-only (joiners were already prompted on the way in). */}
          {onSetDisplayName && (
            <div className="share-identity" data-testid="share-identity">
              <label className="share-bar-label" htmlFor="share-display-name">
                You appear to collaborators as:
              </label>
              <div className="share-identity-row">
                <input
                  ref={nameInputRef}
                  id="share-display-name"
                  className="share-bar-link"
                  data-testid="share-display-name"
                  placeholder="Your name (otherwise “Editor”)"
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  value={nameDraft}
                  onChange={(e) => {
                    setNameDraft(e.target.value);
                    setNameSaved(null);
                  }}
                  onKeyDown={(e) => {
                    if (!e.nativeEvent.isComposing && e.key === "Enter") saveName();
                  }}
                />
                <button
                  type="button"
                  data-testid="share-display-name-save"
                  disabled={!nameDraft.trim()}
                  onClick={saveName}
                >
                  {nameSaved ? "Saved" : "Save"}
                </button>
              </div>
              {nameSaved === false && (
                <Notice
                  severity="warning"
                  testId="share-display-name-unsaved"
                  message={ui("Could not save your name in this browser. It lasts only until you reload the page.")}
                />
              )}
            </div>
          )}
          {error && (
            <Notice severity="error" testId="share-error" message={error} />
          )}
          {role && onRoleChange && (
            <fieldset className="share-role" data-testid="share-role">
              <legend className="share-bar-label">
                {managed
                  ? ui("Anyone signed in with this link can")
                  : "Anyone with this link can"}
              </legend>
              <label className="share-role-option">
                <input
                  type="radio"
                  name="share-role"
                  value="viewer"
                  data-testid="share-role-viewer"
                  checked={role === "viewer"}
                  onChange={() => onRoleChange("viewer")}
                />
                <span>View only</span>
              </label>
              <label className="share-role-option">
                <input
                  type="radio"
                  name="share-role"
                  value="editor"
                  data-testid="share-role-editor"
                  checked={role === "editor"}
                  onChange={() => onRoleChange("editor")}
                />
                <span>Edit</span>
              </label>
            </fieldset>
          )}
          {actionPending === "check" ? (
            <p className="share-popover-pending" role="status">
              Checking existing share links…
            </p>
          ) : actionPending === "start" ? (
            <p className="share-popover-pending" role="status">
              Creating a share link…
            </p>
          ) : connectPhase === "connecting" ? (
            // H8: the room is minted but the socket hasn't opened — hold the
            // copyable link back until the first "connected" status, so a host
            // never sends a link to a room nobody is serving yet.
            <p
              className="share-popover-pending"
              role="status"
              data-testid="share-connecting"
            >
              Connecting… your share link will be ready in a moment.
            </p>
          ) : connectPhase === "unreachable" ? (
            // The handshake never landed. Say so instead of spinning forever —
            // on a relay-less deploy (the Pages demo) nothing else ever will,
            // because the derived wss:// URL is valid and simply goes unanswered.
            <Notice
              severity="warning"
              testId="share-unreachable"
              message={SHARE_UNREACHABLE_MESSAGE}
            />
          ) : link ? (
            <div className="share-bar" data-testid="share-bar">
              <span className="share-bar-label">
                {managed
                  ? ui("Signed-in people with this link can join:")
                  : "Anyone holding this link can join:"}
              </span>
              <input
                ref={linkInputRef}
                className="share-bar-link"
                data-testid="share-link"
                readOnly
                aria-label="Invitation link"
                value={link}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button type="button" data-testid="copy-share-link" disabled={actionPending === "stop"} onClick={handleCopy}>
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          ) : onShare || onExportPdf ? (
            <div className="share-actions">
              {onShare && (
                <button type="button" className="pill-btn" data-testid="start-share" disabled={Boolean(actionPending)} onClick={onShare}>
                  {startLabel}
                </button>
              )}
              {onExportPdf && (
                <button type="button" className="pill-btn" onClick={onExportPdf}>
                  Export PDF instead
                </button>
              )}
            </div>
          ) : null}
          <p className="sr-only" role="status" data-testid="share-status">
            {linkShown && ui(copied ? "Link copied" : "Share link ready")}
          </p>
          {connected && (
            <div
              className={`share-popover-room${stalePresence ? " share-popover-room--stale" : ""}`}
              {...(stalePresence ? { "data-stale": "true" } : {})}
            >
              <span className="share-popover-room-label">In the room</span>
              <span className="presence" data-testid="presence">
                {presenceSummary(peers)}
              </span>
              {peers.length > 0 && (
                <ul className="share-peer-list" data-testid="share-peers">
                  {peers.map((p, i) => (
                    <li key={i} className="share-peer">
                      <span
                        className="presence-dot"
                        style={{ background: peerColor(p) }}
                        aria-hidden="true"
                      />
                      <span className="share-peer-name">
                        {peerDisplayName(p)}
                      </span>
                      {p.isYou && (
                        <span
                          className="share-peer-you"
                          data-testid="share-peer-you"
                        >
                          (you)
                        </span>
                      )}
                      {peerRoleLabel(p) && (
                        <span className="share-peer-role">
                          {peerRoleLabel(p)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {onUnshare && (
            <button
              type="button"
              className="share-unshare"
              data-testid="unshare-button"
              disabled={Boolean(actionPending)}
              onClick={() => {
                const ok = window.confirm(
                  managed
                    ? "Stop sharing this project?\n\nThe server will revoke this project’s live links and disconnect collaborators. People may keep copies they already received."
                    : "Leave this live session?\n\nEditing continues in this browser. Others in the session may keep using the link.",
                );
                if (ok) {
                  void onUnshare().then((stopped) => {
                    if (stopped) close("action");
                  });
                }
              }}
            >
              {actionPending === "stop"
                ? "Stopping sharing…"
                : managed
                  ? "Stop sharing"
                  : "Leave live session"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
