import { useMemo, useState } from "react";
import {
  importedValue,
  sourceValueChoices,
  type WorkbenchFile,
} from "../document-workbench.js";

/** An explicit scalar picker. Clicking a cell fills the established exact selector. */
export function LivingNumberPicker({ files }: { files: WorkbenchFile[] }) {
  const supported = files.filter((f) => /\.(csv|json)$/i.test(f.path));
  // FormData posts a path, but the selected identity must survive reordering
  // and must never transfer to a replacement file at the same path.
  const [chosenId, setChosenId] = useState(() => supported[0]?.fileId);
  const origin = supported.find((f) => f.fileId === chosenId);
  const path = origin?.path ?? "";
  const [filter, setFilter] = useState("");
  const [selector, setSelector] = useState("");
  const [selectedValue, setSelectedValue] = useState<string | null>(null);
  const preview = useMemo(() => {
    try {
      return {
        choices: origin ? sourceValueChoices(origin.text, origin.path) : [],
        error: "",
      };
    } catch (error) {
      return {
        choices: [],
        error:
          error instanceof Error ? error.message : "Source preview unavailable",
      };
    }
  }, [origin?.text, origin?.path]);
  const term = filter.trim().toLowerCase();
  const matches = preview.choices.filter((choice) =>
    [choice.selector, choice.value].some((field) =>
      field.toLowerCase().includes(term),
    ),
  );
  let value = "";
  try {
    if (origin && selector)
      value = importedValue(origin.text, origin.path, selector);
  } catch {
    value = "Value unavailable";
  }
  return (
    <>
      <label>
        Source project file{" "}
        <select
          name="origin"
          aria-label="Source project file"
          required
          value={path}
          onChange={(event) => {
            setChosenId(supported.find(f => f.path === event.target.value)?.fileId);
            setFilter("");
            setSelector("");
            setSelectedValue(null);
          }}
        >
          {!origin && (
            <option value="" disabled>{supported.length ? "Select a data file" : "Import a CSV or JSON first"}</option>
          )}
          {supported.map((f) => (
            <option key={f.fileId} value={f.path}>
              {f.path}
            </option>
          ))}
        </select>
      </label>
      {chosenId && !origin && <p role="status">The selected file is unavailable. Choose a source again.</p>}
      {preview.error && <p role="alert">{preview.error}</p>}
      {preview.choices.length > 0 && (
        <>
          <label>
            Filter selectors or values
            <input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
            />
          </label>
          <span role="status">
            {matches.length
              ? `${matches.length} of ${preview.choices.length} preview values`
              : "No matching preview values. You can still enter an exact path below."}
          </span>
          {filter && (
            <button type="button" onClick={() => setFilter("")}>
              Clear filter
            </button>
          )}
        </>
      )}
      <div style={{ maxHeight: "16rem", overflow: "auto" }}>
        <table aria-label="Source values">
          <thead>
            <tr>
              <th>Selector</th>
              <th>Type</th>
              <th>Value · choose a cell</th>
            </tr>
          </thead>
          <tbody>
            {matches.map((choice) => (
              <tr key={choice.selector}>
                <td>{choice.selector}</td>
                <td>{choice.type}</td>
                <td>
                  <button
                    type="button"
                    aria-pressed={selector === choice.selector}
                    onClick={() => {
                      setSelector(choice.selector);
                      setSelectedValue(choice.value);
                    }}
                  >
                    {choice.value || "(empty text)"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Showing up to 200 values, JSON depth up to 12. Values keep their source
        text; no number reformatting is applied.
      </p>
      <label>
        JSON dot path or CSV row.header{" "}
        <input
          name="selector"
          placeholder="totals.revenue or 1.revenue"
          required
          value={selector}
          onChange={(event) => {
            setSelector(event.target.value);
            setSelectedValue(null);
          }}
        />
      </label>
      {selector && (
        <p>
          Selected value:{" "}
          {selectedValue !== null && selectedValue !== value
            ? `${selectedValue} → `
            : ""}
          {value}
        </p>
      )}
    </>
  );
}
