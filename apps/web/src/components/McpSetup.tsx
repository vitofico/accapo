import { useRef, useState } from "react";

export function McpSnippet({ label, value }: { label: string; value: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  return (
    <div className="settings-identity-row">
      <input
        ref={field}
        aria-label={label}
        readOnly
        value={value}
        onFocus={(event) => event.currentTarget.select()}
      />
      <button
        type="button"
        className="settings-secondary"
        aria-label={`Copy ${label}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setStatus("Copied");
          } catch {
            field.current?.select();
            setStatus("Copy manually");
          }
          setTimeout(() => setStatus(""), 2500);
        }}
      >
        {status || "Copy"}
      </button>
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
