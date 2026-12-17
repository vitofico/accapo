import { isSafeProjectPath, type ProjectInput } from "@galley/shared";
import type { OrganizationPreset } from "./organization-model.js";
import {
  isOrganizationDestination,
  organizationHeadingRows,
  resolvePath,
  type OrganizationSuggestion,
} from "./organization.js";
import { stripTypstComments } from "./typst-comments.js";

interface MaintenanceRules {
  sections: string;
  figures: string;
  references: string;
  naming: "preserve" | "kebab" | "snake";
  sectionLines: number;
  preset: OrganizationPreset;
}

const limit = 32;
const key = (path: string) => path.normalize().toLowerCase();
const byPath = (a: { path: string }, b: { path: string }) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/** Generic YAML may be configuration or data. Only route named bibliographies. */
export function conventionGroup(path: string): "figures" | "references" | null {
  if (/\.(?:png|jpe?g|svg|gif|webp|avif)$/i.test(path)) return "figures";
  if (
    /\.bib$/i.test(path) ||
    /(?:^|[-_. ])(?:bib|bibliography|refs?|references?|sources)(?:[-_. ].*)?\.ya?ml$/i.test(
      path.slice(path.lastIndexOf("/") + 1),
    )
  )
    return "references";
  return null;
}

function nameStem(value: string, naming: MaintenanceRules["naming"]) {
  if (naming === "preserve") return value;
  return (
    value
      .normalize()
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(naming === "snake" ? "_" : "-") ?? ""
  );
}

/** Offline suggestions use only file names and Typst structure. Never inspect
 * binary contents, follow includes recursively, or edit the supplied snapshot. */
export function maintenanceSuggestions(
  input: ProjectInput,
  rules: MaintenanceRules,
): OrganizationSuggestion {
  const plan: OrganizationSuggestion = { moves: [], sections: [] };
  const main = input.files.find((f) => f.path === input.main);
  if (!main || !isSafeProjectPath(input.main) || !/\.typ$/i.test(input.main))
    return plan;
  const { naming } = rules;
  const files = [...input.files, ...(input.binaryFiles ?? [])].sort(byPath);
  const taken = new Set(files.map((f) => key(f.path)));
  const folders = new Set<string>();
  function reserveParents(path: string) {
    for (let i = path.indexOf("/", 1); i >= 0; i = path.indexOf("/", i + 1))
      folders.add(path.slice(0, i));
  }
  for (const path of taken) reserveParents(path);
  if (
    taken.size !== files.length ||
    files.some((f) => folders.has(key(f.path)))
  )
    return plan;
  function folder(dir: string) {
    if (!isOrganizationDestination(dir)) return null;
    const canonical = key(dir);
    for (const file of taken)
      if (canonical === file || canonical.startsWith(file + "/")) return null;
    reserveParents(canonical);
    folders.add(canonical);
    return dir;
  }
  const destinations = {
    figures: folder(rules.figures),
    references: folder(rules.references),
    sections: folder(rules.sections),
  };
  function destination(dir: string, filename: string, from?: string) {
    const dot = filename.lastIndexOf(".");
    if (dot <= 0 || filename.length > 300) return null;
    const stem = nameStem(filename.slice(0, dot), naming);
    const ext = filename.slice(dot);
    const base = dir + "/" + stem;
    if (!stem || (from && key(from) === key(base + ext))) return null;
    for (let n = 1; n <= limit; n++) {
      const suffix = n === 1 ? "" : (naming === "snake" ? "_" : "-") + n;
      const path = base + suffix + ext;
      if (!isOrganizationDestination(path)) return null;
      const id = key(path);
      if (taken.has(id) || folders.has(id)) continue;
      taken.add(id);
      return path;
    }
    return null;
  }

  for (const file of files) {
    const from = file.path;
    if (from === main.path || !isSafeProjectPath(from)) continue;
    const slash = from.lastIndexOf("/");
    const dir = from.slice(0, slash);
    const name = from.slice(slash + 1);
    if (
      name.startsWith(".") ||
      /(?:^|[-_. ])(?:styles?|templates?|theme|layout|preamble|config)(?:[-_. ].*)?\.typ$/i.test(
        name,
      )
    )
      continue;
    let target: string | null;
    if (dir) {
      // Only rename direct children. Nested folders may have independent conventions.
      if (naming === "preserve" || !Object.values(destinations).includes(dir))
        continue;
      target = dir;
    } else {
      const group = conventionGroup(from);
      if (group) target = destinations[group];
      else if (
        "text" in file &&
        /\.typ$/i.test(name) &&
        organizationHeadingRows(file.text).length
      )
        target = destinations.sections;
      else continue;
    }
    if (target === null) continue;
    const to = destination(target, name, from);
    if (to) plan.moves.push({ from, to });
    if (plan.moves.length === limit) return plan;
  }

  const dir = destinations.sections;
  if (
    rules.preset === "minimal" ||
    !Number.isInteger(rules.sectionLines) ||
    rules.sectionLines <= 0 ||
    dir === null
  )
    return plan;
  const rows = organizationHeadingRows(main.text);
  const first = rows[0];
  if (!first) return plan;
  // A single-heading manuscript is already one unit. An existing chapter
  // include before it indicates a newly written sibling in an organized book.
  if (rows.length === 1) {
    const preface = stripTypstComments(main.text.slice(0, first.start));
    const existing = new Set(input.files.map((file) => file.path));
    const included = [
      ...preface.matchAll(/^[ \t]*#include\s+"([^"\\\r\n]+\.typ)"/gim),
    ].some((match) => {
      const path = resolvePath(main.path, match[1]!);
      return (
        path &&
        path.startsWith(dir + "/") &&
        path !== main.path &&
        existing.has(path)
      );
    });
    if (!included) return plan;
  }

  const counts = new Map<string, number>();
  for (const { heading } of rows)
    counts.set(heading, (counts.get(heading) ?? 0) + 1);
  for (const [i, { heading, start }] of rows.entries()) {
    if (counts.get(heading) !== 1) continue;
    const source = main.text.slice(start, rows[i + 1]?.start).trimEnd();
    if (source.split("\n", rules.sectionLines).length < rules.sectionLines)
      continue;
    // Do not create a wrapper around existing chapter includes or empty headings.
    const body = stripTypstComments(source.slice(heading.length));
    if (!body.trim() || /^[ \t]*#include\b/m.test(body)) continue;
    const title = stripTypstComments(heading, true)
      .replace(/<[^<>]+>\s*$/, "")
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ");
    if (!title) continue;
    const to = destination(dir, title + ".typ");
    if (to) plan.sections.push({ from: main.path, heading, to });
    if (plan.moves.length + plan.sections.length === limit) break;
  }
  return plan;
}
