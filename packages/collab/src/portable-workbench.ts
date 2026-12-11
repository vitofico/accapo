/** Exact, bounded allowlist for portable user-authored workbench records.
 * Unknown fields are rejected so future device/private fields cannot leak by default. */
export const PORTABLE_WORKBENCH_PATH = ".galley/workbench.json";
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
      const profile = p as Record<string, unknown>;
      if (
        Object.keys(profile).sort().join(",") !==
          "maxBytes,maxPages,paper,requireEmbeddedFonts" ||
        typeof profile.maxPages !== "number" ||
        !Number.isInteger(profile.maxPages) ||
        profile.maxPages < 1 ||
        profile.maxPages > 10000 ||
        typeof profile.maxBytes !== "number" ||
        !Number.isInteger(profile.maxBytes) ||
        profile.maxBytes < 1 ||
        profile.maxBytes > 64 * 1024 * 1024 ||
        !["any", "a4", "letter"].includes(String(profile.paper)) ||
        typeof profile.requireEmbeddedFonts !== "boolean"
      )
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
