import { useEffect, useRef, useState } from "react";
import type { MailboxReviewResult } from "../mailbox-review.js";
/** A check describes one frozen proposal/project generation, never a later edit. */
export function MailboxCompileCheck({
  check,
  revision,
  records,
}: {
  check: () => Promise<MailboxReviewResult>;
  revision: unknown;
  records: unknown;
}) {
  const [result, setResult] = useState<{
    revision: unknown;
    records: unknown;
    value: MailboxReviewResult;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    setChecking(false);
    return () => {
      generation.current++;
    };
  }, [revision, records]);
  const current =
    result !== null &&
    result.revision === revision &&
    result.records === records
      ? result.value
      : null;
  const run = async () => {
    const stamp = ++generation.current;
    setChecking(true);
    try {
      const value = await check();
      if (stamp === generation.current) setResult({ revision, records, value });
    } catch {
      if (stamp === generation.current)
        setResult({
          revision,
          records,
          value: {
            status: "unchecked",
            reason:
              "The scratch compiler is unavailable. The live document was not changed.",
          },
        });
    } finally {
      if (stamp === generation.current) setChecking(false);
    }
  };
  return (
    <section
      className="mailbox-compile-check"
      aria-label="Proposed build check"
      data-testid="mailbox-compile-check"
    >
      <p role="status">
        {checking
          ? "Checking proposed changes locally…"
          : current?.status === "checked"
            ? current.check.ok
              ? "Proposed changes compile in this snapshot."
              : "Proposed changes have compile errors."
            : (current?.reason ?? "Proposed changes are unchecked.")}
      </p>
      {current?.status === "checked" &&
        current.check.diagnostics.length > 0 && (
          <ul>
            {current.check.diagnostics.map((diagnostic, index) => (
              <li key={index}>
                {diagnostic.severity}: {diagnostic.message}
              </li>
            ))}
          </ul>
        )}
      <button
        type="button"
        data-testid="check-mailbox-proposal"
        disabled={checking}
        onClick={() => void run()}
      >
        {checking ? "Checking…" : "Check proposed changes"}
      </button>
      <p>
        Checks use a separate scratch copy. Accept still checks the current
        document for conflicts.
      </p>
    </section>
  );
}
