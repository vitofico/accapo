/** A `<prefix>-<uuid>` id. The fallback serves insecure origins, which have no `randomUUID`. */
export function newId(prefix: "proj" | "ver"): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const token =
    typeof c?.randomUUID === "function"
      ? c.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${token}`;
}
