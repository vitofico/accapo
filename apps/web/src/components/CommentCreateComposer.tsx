/**
 * `CommentCreateComposer` (Comments Phase A, Layer 3) — the tiny point-anchored
 * composer that opens after the floating "Comment" bubble is clicked. Shows the
 * quoted selection + a one-field body; submitting hands the body to the host,
 * which calls `createThread` (an author-tagged CRDT transaction). Cancel / Escape
 * / outside-click discards.
 *
 * Shares the `.comment-card` chrome + the `useDismissable` contract with
 * `CommentThreadCard`; positioned with `clampMenuPosition` like the thread card.
 */
import { useEffect, useRef, useState } from "react";
import { useCommentPopover } from "./use-comment-popover.js";
import "./comments.css";

export function CommentCreateComposer({
  unavailable = false,
  anchorText,
  anchor,
  onSubmit,
  onClose,
}: {
  /** The selected text the new thread will be anchored to (quoted for context). */
  anchorText: string;
  unavailable?: boolean;
  /** The on-screen rect to anchor the composer under (the bubble / selection). */
  anchor: DOMRect;
  /** Open the thread with this first-message body (host calls `createThread`). */
  onSubmit: (body: string) => void;
  onClose: () => void;
}) {
  const { rootRef, position, close } = useCommentPopover(anchor, onClose);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState("");

  // Focus the body field once mounted so the user can type immediately.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = () => {
    const body = draft.trim();
    if (unavailable || body === "") return;
    onSubmit(body);
  };

  return (
    <div
      ref={rootRef}
      className="comment-card"
      role="dialog"
      aria-label="New comment"
      data-testid="comment-create"
      style={{ left: position.x, top: position.y }}
    >
      <blockquote className="comment-quote" data-testid="comment-create-anchor-text">
        {anchorText}
      </blockquote>
      {unavailable && <p role="alert">This file is unavailable for comments. Copy your draft before closing.</p>}
      <div className="comment-composer">
        <textarea
          ref={inputRef}
          className="comment-input"
          aria-label="New comment text"
          rows={Math.min(6, draft.split("\n", 6).length + 1)}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          data-testid="comment-create-input"
          placeholder="Add a comment…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <small className="comment-help">
          {draft && !draft.trim() ? "Add text before posting." : <>
            <span>Ctrl/⌘ + Enter to post</span>
            {draft && <span>{Array.from(draft.trim()).length} characters</span>}
          </>}
        </small>
        <div className="comment-actions">
          <button
            type="button"
            className="comment-btn comment-btn--ghost"
            data-testid="comment-create-cancel"
            onClick={() => close("action")}
          >
            Cancel
          </button>
          <span className="comment-actions-spacer" />
          <button
            type="button"
            className="comment-btn comment-btn--primary"
            data-testid="comment-create-submit"
            disabled={unavailable || draft.trim() === ""}
            onClick={submit}
          >
            Comment
          </button>
        </div>
      </div>
    </div>
  );
}
