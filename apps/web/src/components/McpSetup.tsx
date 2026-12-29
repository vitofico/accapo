import { useRef, useState } from "react";
import { ui } from "../ui-locale.js";

/** Copy a field's value. When the clipboard is blocked, select the field instead
 * and say so. `reveal` runs first, for a value that is shown masked. */
export function useCopyField() {
  const field = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<"" | "Copied" | "Copy manually">("");
  const copy = async (value: string, reveal?: () => void) => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copied");
    } catch {
      reveal?.();
      field.current?.focus();
      field.current?.select();
      setStatus("Copy manually");
    }
    setTimeout(() => setStatus(""), 2500);
  };
  return { field, status, copy };
}

/** Says the result of a copy: the button's own label change is not announced. */
export function CopyStatus({ status }: { status: string }) {
  return (
    <span className="sr-only" role="status">
      {status === "Copy manually"
        ? ui("The browser blocked copying. The text is selected, copy it by hand.")
        : status && ui(status)}
    </span>
  );
}

export function McpSnippet({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId?: string;
}) {
  const { field, status, copy } = useCopyField();
  return (
    <div className="settings-identity-row">
      <input
        ref={field}
        aria-label={label}
        data-testid={testId}
        autoComplete="off"
        readOnly
        value={value}
        onFocus={(event) => event.currentTarget.select()}
      />
      <button
        type="button"
        className="settings-secondary"
        aria-label={`Copy ${label}`}
        onClick={() => void copy(value)}
      >
        {ui(status || "Copy")}
      </button>
      <CopyStatus status={status} />
    </div>
  );
}

export function McpCheck() {
  return (
    <>
      <p className="settings-note">
        Restart your client and paste this into chat to check access.
      </p>
      <McpSnippet
        label="MCP test prompt"
        value="Use Accapo to call get_capabilities and list_projects. Tell me the connection mode and project names. Make no changes."
      />
    </>
  );
}
