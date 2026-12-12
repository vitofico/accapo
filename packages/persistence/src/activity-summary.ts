import type { ConnectorActivityEntry } from "@galley/shared";

/**
 * The changes behind a trail, newest first: each change once, in the state its
 * latest entry gives it. A `started` with nothing after it is a change that was
 * cut short; it is shown as such, with its checkpoint.
 */
export function foldConnectorActivity(
  entries: readonly ConnectorActivityEntry[],
): ConnectorActivityEntry[] {
  const byChange = new Map<string, ConnectorActivityEntry>();
  for (const entry of entries) {
    const seen = byChange.get(entry.changeId);
    if (seen === undefined || seen.state === "started")
      byChange.set(entry.changeId, entry);
  }
  return [...byChange.values()].sort((a, b) => b.atMs - a.atMs);
}
