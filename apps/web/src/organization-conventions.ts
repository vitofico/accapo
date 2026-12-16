import { ORGANIZATION_PREFIX } from "./library-activity.js";
import {
  conventionGroup,
  isOrganizationDestination,
  type OrganizationPreset,
  type OrganizationSuggestion,
} from "@galley/agent";

export interface OrganizationConventions {
  preset: OrganizationPreset;
  sections: string;
  figures: string;
  references: string;
  naming: "preserve" | "kebab" | "snake";
  sectionLines: number;
}

export function defaultConventions(): OrganizationConventions {
  return {
    preset: "structured",
    sections: "/sections",
    figures: "/figures",
    references: "/references",
    naming: "preserve",
    sectionLines: 150,
  };
}

const groups = ["sections", "figures", "references"] as const;
type Group = (typeof groups)[number];

// Match the maintenance planner's test destination, including the path limit.
function safeFolder(path: string) {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    isOrganizationDestination(path + "/file.typ")
  );
}

export function conventionError(value: OrganizationConventions): string | null {
  if (
    !value ||
    !["minimal", "structured", "book", "academic", "custom"].includes(
      value.preset,
    )
  )
    return "Choose an organization preset.";
  for (const group of groups) {
    if (!safeFolder(value[group]))
      return `Choose an absolute, non-hidden folder for ${group} without a trailing slash (for example /${group}).`;
  }
  if (!["preserve", "kebab", "snake"].includes(value.naming))
    return "Choose a filename style.";
  if (
    !Number.isInteger(value.sectionLines) ||
    value.sectionLines < 20 ||
    value.sectionLines > 2000
  )
    return "Enter a whole number between 20 and 2,000 lines.";
  return null;
}

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Infer only from approved destinations. Keep ambiguous or absent preferences
 * unchanged and never retain the section titles or individual filenames. */
export function inferConventions(
  suggestion: OrganizationSuggestion,
  previous: OrganizationConventions,
): OrganizationConventions {
  const next = { ...previous };
  const folders = {
    sections: new Set<string>(),
    figures: new Set<string>(),
    references: new Set<string>(),
  };
  const styles = new Set<OrganizationConventions["naming"]>();
  for (const change of [...suggestion.moves, ...suggestion.sections]) {
    const { from, to } = change;
    const folder = to.slice(0, to.lastIndexOf("/"));
    const extraction = "heading" in change;
    let group: Group | null = conventionGroup(to);
    if (
      extraction ||
      (/\.typ$/i.test(to) && /^(?:sections|chapters)$/i.test(basename(folder)))
    )
      group = "sections";
    if (group) folders[group].add(folder);
    if (!extraction && basename(from) === basename(to)) continue;
    const stem = basename(to).replace(/\.[^.]*$/, "");
    if (stem !== stem.toLowerCase()) styles.add("preserve");
    else if (/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+$/u.test(stem))
      styles.add("kebab");
    else if (/^[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)+$/u.test(stem))
      styles.add("snake");
    else if (/[ _.-]/.test(stem)) styles.add("preserve");
  }
  for (const group of groups) {
    const [folder] = folders[group];
    if (folders[group].size === 1 && folder && safeFolder(folder))
      next[group] = folder;
  }
  const [style] = styles;
  if (styles.size === 1 && style && style !== "preserve") next.naming = style;
  return next;
}

export function conventionKey(projectId: string): string {
  return ORGANIZATION_PREFIX + projectId;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Presence of a valid, project-specific entry is the opt-in. */
export function readConventions(
  projectId: string,
  storage?: Store,
): OrganizationConventions | null {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(
      conventionKey(projectId),
    );
    if (!raw || raw.length > 4096) return null;
    const value = JSON.parse(raw) as OrganizationConventions;
    return !conventionError(value) && Object.keys(value).length === 6
      ? value
      : null;
  } catch {
    return null;
  }
}

export function saveConventions(
  projectId: string,
  value: OrganizationConventions | null,
  storage?: Store,
): boolean {
  try {
    const store = storage ?? globalThis.localStorage;
    const key = conventionKey(projectId);
    if (value === null) store.removeItem(key);
    else {
      if (conventionError(value)) return false;
      const { preset, sections, figures, references, naming, sectionLines } =
        value;
      store.setItem(
        key,
        JSON.stringify({
          preset,
          sections,
          figures,
          references,
          naming,
          sectionLines,
        }),
      );
    }
    return true;
  } catch {
    return false;
  }
}
