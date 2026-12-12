import { useRef, useEffect } from "react";
import { useFocusTrap } from "./use-focus-trap.js";
import type { MovePlan } from "../writing-paths.js";

export function MoveReview({
  plan,
  onClose,
  apply,
}: {
  plan: MovePlan;
  onClose: () => void;
  apply: (links: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useFocusTrap(host, true);
  useEffect(() => {
    host.current?.querySelector("button")?.focus();
  }, []);
  return (
    <div
      ref={host}
      role="dialog"
      aria-modal="true"
      aria-label="Review file move"
      className="authoring-backdrop"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
    >
      <section className="authoring-panel">
        <header className="authoring-header">
          <h2>Review file move</h2>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </header>
        <div className="authoring-body">
          {plan.moves.map((m) => (
            <p key={m.fileId}>
              {m.oldPath} → {m.newPath}
            </p>
          ))}
          {plan.changes.length > 0 && (
            <>
              <h3>Suggested link updates</h3>
              {plan.changes.map((c) => (
                <p key={c.fileId + c.from}>
                  {c.path} · <del>{c.before}</del> → <ins>{c.after}</ins>
                </p>
              ))}
            </>
          )}
          {plan.manual.length > 0 && (
            <p>
              Check computed or ambiguous paths manually in{" "}
              {plan.manual.join(", ")}.
            </p>
          )}
          <div className="authoring-actions">
            <button type="button" onClick={() => apply(false)}>
              Move only
            </button>
            {plan.changes.length > 0 && (
              <button
                type="button"
                className="authoring-primary"
                onClick={() => apply(true)}
              >
                Move and update links
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
