/** Exact, bounded allowlist for portable user-authored workbench records.
 * Unknown fields are rejected so future device/private fields cannot leak by default. */
export const PORTABLE_WORKBENCH_PATH = ".galley/workbench.json";

function validLimits(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (
    Object.keys(p).sort().join(",") ===
      "maxBytes,maxPages,paper,requireEmbeddedFonts" &&
    typeof p.maxPages === "number" &&
    Number.isInteger(p.maxPages) &&
    p.maxPages >= 1 &&
    p.maxPages <= 10000 &&
    typeof p.maxBytes === "number" &&
    Number.isInteger(p.maxBytes) &&
    p.maxBytes >= 1 &&
    p.maxBytes <= 64 * 1024 * 1024 &&
    typeof p.paper === "string" &&
    ["any", "a4", "letter"].includes(p.paper) &&
    typeof p.requireEmbeddedFonts === "boolean"
  );
}

function validVenue(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).some(
      (k) => !["version", "name", "source", "date", "profile"].includes(k),
    ) ||
    v.version !== 1 ||
    typeof v.name !== "string" ||
    !v.name.trim() ||
    v.name.length > 160 ||
    !validLimits(v.profile)
  )
    return false;
  if (
    v.date !== undefined &&
    (typeof v.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(v.date) ||
      !Number.isFinite(Date.parse(v.date)) ||
      new Date(v.date).toISOString().slice(0, 10) !== v.date)
  )
    return false;
  if (v.source !== undefined) {
    if (
      typeof v.source !== "string" ||
      v.source.length > 2048 ||
      !/^https:\/\//i.test(v.source)
    )
      return false;
    const url = new URL(v.source);
    if (url.protocol !== "https:" || url.username || url.password) return false;
  }
  return true;
}

export function validPortableWorkbench(text: string): boolean {
  if (new TextEncoder().encode(text).byteLength > 2_000_000) return false;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const root = value as Record<string, unknown>;
    if (
      root.version !== 1 ||
      Object.keys(root).sort().join(",") !==
        (root.submissionProfile === undefined
          ? "bindings,evidence,reviews,version"
          : "bindings,evidence,reviews,submissionProfile,version")
    )
      return false;
    if (root.submissionProfile !== undefined) {
      const p = root.submissionProfile;
      if (!p || typeof p !== "object" || Array.isArray(p)) return false;
      const { venue, overrideKeys, ...limits } = p as Record<string, unknown>;
      if (overrideKeys !== undefined && (
        venue === undefined || !Array.isArray(overrideKeys) ||
        overrideKeys.length > 4 || new Set(overrideKeys).size !== overrideKeys.length ||
        !overrideKeys.every(k => typeof k === "string" && Object.hasOwn(limits, k))
      )) return false;
      if (!validLimits(limits) || (venue !== undefined && !validVenue(venue)))
        return false;
    }
    const schemas = {
      bindings: [
        "id",
        "name",
        "sourcePath",
        "sourceVersion",
        "selector",
        "value",
        "targetPath",
        "passage",
      ],
      evidence: [
        "id",
        "targetPath",
        "passage",
        "sourcePath",
        "sourceVersion",
        "excerpt",
        "reviewed",
      ],
      reviews: [
        "id",
        "comment",
        "targetPath",
        "passage",
        "revision",
        "response",
        "state",
      ],
    };
    let count = 0;
    const ids = new Set<string>();
    for (const [key, fields] of Object.entries(schemas)) {
      const rows = root[key];
      if (!Array.isArray(rows)) return false;
      count += rows.length;
      if (count > 100) return false;
      for (const row of rows) {
        const optional =
          key === "evidence"
            ? ["targetAnchor", "sourceAnchor"]
            : key === "reviews"
              ? ["targetAnchor", "reviewer"]
              : [];
        if (
          !row ||
          typeof row !== "object" ||
          Array.isArray(row) ||
          Object.keys(row).some(
            (field) => !fields.includes(field) && !optional.includes(field),
          ) ||
          fields.some((field) => !Object.hasOwn(row, field)) ||
          optional.some(
            (field) =>
              Object.hasOwn(row, field) &&
              (typeof row[field] !== "string" ||
                new TextEncoder().encode(row[field]).byteLength > 64_000),
          )
        )
          return false;
        for (const field of fields) {
          const entry: unknown = row[field];
          if (field === "reviewed") {
            if (typeof entry !== "boolean") return false;
          } else if (
            typeof entry !== "string" ||
            new TextEncoder().encode(entry).byteLength >
              (field === "sourceVersion" ? 500_000 : 64_000)
          )
            return false;
        }
        if (!row.id || ids.has(row.id)) return false;
        ids.add(row.id);
        if (
          key === "reviews" &&
          !["open", "addressed", "declined"].includes(row.state)
        )
          return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Only the exact exported path (or canonical CRDT form) may carry user records. */
export function portableWorkbenchFromTree(
  tree: readonly { path: string; text?: string }[],
): string | undefined {
  const entries = tree.filter(
    (file) =>
      file.path === PORTABLE_WORKBENCH_PATH ||
      file.path === `/${PORTABLE_WORKBENCH_PATH}`,
  );
  if (
    entries.length > 1 ||
    (entries[0] &&
      (typeof entries[0].text !== "string" ||
        !validPortableWorkbench(entries[0].text)))
  )
    throw new Error("Workbench metadata is duplicate or invalid");
  return entries[0]?.text;
}
