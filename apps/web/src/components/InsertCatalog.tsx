import { useState } from "react";
import { filterCommands, groupCommands } from "../commands/registry.js";
import { insertTools } from "../commands/authoring.js";
import type { useCommandHistory } from "../commands/use-command-history.js";
import "./insert-catalog.css";

type History = ReturnType<typeof useCommandHistory>;

export function InsertCatalog({
  history,
  close,
}: {
  history: History;
  close: () => void;
}) {
  const [query, search] = useState("");
  const tools = insertTools(history.actions);
  const items = query.trim()
    ? filterCommands(tools, query)
    : history.order(tools);
  const groups = groupCommands(items);
  return (
    <div
      className="insert-catalog"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          if (query) {
            event.stopPropagation();
            event.preventDefault();
            search("");
          }
          return;
        }
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            ".tool-action",
          ),
        );
        const current = buttons.indexOf(event.target as HTMLButtonElement);
        if (event.target instanceof HTMLInputElement && event.key === "Enter")
          buttons[0]?.click();
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        buttons[
          current < 0
            ? direction === 1
              ? 0
              : buttons.length - 1
            : (current + direction + buttons.length) % buttons.length
        ]?.focus();
      }}
    >
      <header className="authoring-header">
        <h2 className="authoring-title">Insert</h2>
        <button
          className="authoring-close"
          type="button"
          onClick={close}
          aria-label="Close Insert"
        >
          ×
        </button>
      </header>
      <input
        type="search"
        aria-label="Search tools"
        placeholder="Search tools…"
        value={query}
        onChange={(event) => search(event.currentTarget.value)}
      />
      <div className="tool-list">
        {groups.map(({ group, items }) => (
          <section key={group}>
            <h3>{group}</h3>
            {items.map((c) => {
              const pinned = history.pinned.includes(c.id);
              return (
                <div key={c.id} className="tool-row">
                  <button
                    type="button"
                    className="tool-action"
                    data-testid={c.tool!.testId}
                    onClick={c.run}
                  >
                    <span aria-hidden="true">{c.tool!.icon}</span>
                    <span>
                      {c.title}
                      {c.ai && <small className="tool-ai">AI</small>}
                      <small>{c.tool!.hint}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="tool-pin"
                    aria-pressed={pinned}
                    aria-label={`Pin ${c.title}`}
                    title={pinned ? "Unpin" : "Pin"}
                    onClick={() => history.togglePin(c.id)}
                  >
                    {pinned ? "★" : "☆"}
                  </button>
                </div>
              );
            })}
          </section>
        ))}
        {!items.length && <p role="status">No matching tools</p>}
      </div>
      <footer>
        Type <kbd>/</kbd> on an empty line to insert while writing.
      </footer>
    </div>
  );
}

export function InsertTarget({
  path,
  line,
  selected,
  end,
  change,
  refresh,
}: {
  path?: string | undefined;
  line: number | null;
  selected: boolean;
  end: boolean;
  change: (end: boolean) => void;
  refresh: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const stale = !end && line === null;
  return (
    <div className="insert-target">
      <div>
        {stale ? (
          <span role="alert">Choose a new insertion point</span>
        ) : (
          <span title={path}>
            {path} ·{" "}
            {end
              ? "End of file"
              : (selected ? "Replace selection · " : "") + "Line " + line}
          </span>
        )}
        <button
          type="button"
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          {editing ? "Done" : "Change"}
        </button>
      </div>
      {(editing || stale) && (
        <div>
          <select
            aria-label="Insert"
            value={end ? "end" : "selection"}
            onChange={(event) => change(event.currentTarget.value === "end")}
          >
            <option value="selection">
              {selected ? "Replace selection" : "Saved caret"}
            </option>
            <option value="end">At end</option>
          </select>
          <button
            type="button"
            onClick={() => {
              refresh();
              setEditing(false);
            }}
          >
            Use current location
          </button>
        </div>
      )}
    </div>
  );
}
