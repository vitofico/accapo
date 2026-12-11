import { useMemo, useState } from "react";
import {
  importedValue,
  sourceValueChoices,
  type WorkbenchFile,
} from "../document-workbench.js";

/** An explicit scalar picker. Clicking a cell fills the established exact selector. */
export function LivingNumberPicker({ files }: { files: WorkbenchFile[] }) {
  const supported = files.filter((f) => /\.(csv|json)$/i.test(f.path));
  const [chosenPath, setChosenPath] = useState("");
  const path = chosenPath || supported[0]?.path || "";
  const origin = supported.find((f) => f.path === path);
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
            setChosenPath(event.target.value);
            setSelector("");
            setSelectedValue(null);
          }}
        >
          {!supported.length && (
            <option value="">Import a CSV or JSON first</option>
          )}
          {supported.map((f) => (
            <option key={f.fileId} value={f.path}>
              {f.path}
            </option>
          ))}
        </select>
      </label>
      {preview.error && <p role="alert">{preview.error}</p>}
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
            {preview.choices.map((choice) => (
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
