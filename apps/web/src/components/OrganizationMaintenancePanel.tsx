import { useMemo, useState } from "react";
import {
  maintenanceSuggestions,
  type OrganizationSuggestion,
} from "@galley/agent";
import type { ProjectInput } from "@galley/shared";
import {
  conventionError,
  defaultConventions,
  type OrganizationConventions,
} from "../organization-conventions.js";
import type { DuplicateGroup } from "../organization-duplicates.js";
import { OrganizationDuplicates } from "./OrganizationDuplicates.js";
import type { OrganizationMaintenance } from "./use-organization-maintenance.js";

const folders = {
  sections: "Sections",
  figures: "Figures",
  references: "References",
} as const;
const naming = {
  preserve: "Keep filenames",
  kebab: "lowercase-with-dashes",
  snake: "lowercase_with_underscores",
};

export function ConventionSummary({
  rules,
}: {
  rules: OrganizationConventions;
}) {
  return (
    <p className="organization-note">
      Sections in <bdi>{rules.sections}</bdi>, figures in{" "}
      <bdi>{rules.figures}</bdi> and references in <bdi>{rules.references}</bdi>
      .{" "}
      {rules.naming === "preserve"
        ? "Keep current filenames."
        : `Use lowercase filenames with ${rules.naming === "kebab" ? "dashes" : "underscores"}.`}{" "}
      {rules.preset === "minimal"
        ? "Keep sections together."
        : `Suggest extracting sections of ${rules.sectionLines} lines or more.`}
    </p>
  );
}

export function OrganizationMaintenancePanel({
  maintenance,
  input,
  groups,
  onReview,
  disabled,
}: {
  maintenance: OrganizationMaintenance;
  input: ProjectInput | undefined;
  groups: DuplicateGroup[];
  onReview: (proposal: OrganizationSuggestion) => void;
  disabled: boolean;
}) {
  const { rules, save, available } = maintenance;
  const [draft, setDraft] = useState(() => rules ?? defaultConventions());
  const [failure, setFailure] = useState(false);
  const issue = conventionError(draft);
  // Review uses only the saved conventions (or defaults on first use).
  // Don't rescan the manuscript while someone types a folder name.
  const proposal = useMemo(
    () => input && maintenanceSuggestions(input, rules ?? defaultConventions()),
    [input, rules],
  );
  const count = proposal ? proposal.moves.length + proposal.sections.length : 0;
  const dirty = Object.entries(rules ?? defaultConventions()).some(
    ([key, value]) => draft[key as keyof OrganizationConventions] !== value,
  );
  function persist(value: OrganizationConventions | null) {
    const ok = save(value);
    setFailure(!ok);
    if (ok) setDraft(value ?? defaultConventions());
  }
  return (
    <>
      <p>
        Check for loose files, inconsistent names and long sections on this
        device. These checks never call a model or change your files.
      </p>
      <OrganizationDuplicates groups={groups} />
      <div className="organization-local">
        <h3>{rules ? "Your conventions" : "Suggested conventions"}</h3>
        <ConventionSummary rules={rules ?? defaultConventions()} />
        {proposal &&
          (count ? (
            <button
              type="button"
              className="authoring-primary"
              disabled={disabled || dirty}
              onClick={() => onReview(proposal)}
            >
              Review {count} {count === 1 ? "suggestion" : "suggestions"}
            </button>
          ) : (
            <p>No structural changes suggested.</p>
          ))}
      </div>
      {available ? (
        <details className="organization-settings">
          <summary>
            {rules ? "Edit conventions" : "Set up ongoing checks"}
          </summary>
          <p className="organization-note">
            Save folder and naming preferences for this project in this browser.
            After you pause editing, suggestions appear in Files.
          </p>
          <div className="organization-fields">
            {(Object.keys(folders) as (keyof typeof folders)[]).map((key) => (
              <label key={key}>
                {folders[key]} folder
                <input
                  className="authoring-input"
                  value={draft[key]}
                  maxLength={291}
                  spellCheck={false}
                  onChange={(event) =>
                    setDraft({ ...draft, [key]: event.target.value })
                  }
                />
              </label>
            ))}
            <label>
              Filename style
              <select
                className="authoring-input"
                value={draft.naming}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    naming: event.target
                      .value as OrganizationConventions["naming"],
                  })
                }
              >
                {Object.entries(naming).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Section extraction
              <select
                className="authoring-input"
                value={draft.preset === "minimal" ? "off" : "on"}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    sectionLines:
                      event.target.value === "off"
                        ? (rules ?? defaultConventions()).sectionLines
                        : draft.sectionLines,
                    preset:
                      event.target.value === "off"
                        ? "minimal"
                        : rules && rules.preset !== "minimal"
                          ? rules.preset
                          : "structured",
                  })
                }
              >
                <option value="on">Suggest long sections</option>
                <option value="off">Never split sections</option>
              </select>
            </label>
            <label>
              Minimum section lines
              <input
                className="authoring-input"
                type="number"
                min={20}
                max={2000}
                disabled={draft.preset === "minimal"}
                value={draft.sectionLines || ""}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    sectionLines: Number(event.target.value),
                  })
                }
              />
            </label>
          </div>
          {(issue || failure) && (
            <p role="alert">
              {issue ??
                "This browser could not update your conventions. Check browser storage and try again."}
            </p>
          )}
          <div className="organization-setting-buttons">
            <button
              type="button"
              className="authoring-primary"
              disabled={disabled || !!issue || (!!rules && !dirty)}
              onClick={() => persist(draft)}
            >
              Save conventions
            </button>
            {rules && (
              <button
                type="button"
                className="authoring-secondary"
                disabled={disabled}
                onClick={() => persist(null)}
              >
                Forget and stop checks
              </button>
            )}
          </div>
        </details>
      ) : (
        <p className="organization-note">
          Ongoing checks are available in your own saved projects.
        </p>
      )}
      {rules && (
        <p role="status" className="organization-note">
          Ongoing checks are on for this project.
        </p>
      )}
    </>
  );
}
