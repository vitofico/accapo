/** Local review of host-supplied records. Matching identity is not authentication. */
export const MAX_HOST_RECORD_BYTES = 64 * 1024;
export const MAX_HOST_RECORDS = 20;
interface HostIdentity {
  version: 1;
  subjectHash: string;
}
export type HostAccountRecord =
  | (HostIdentity & {
      kind: "preflight";
      shared: string[];
      transferGroups: string[];
      closed: boolean;
    })
  | (HostIdentity & { kind: "status"; state: "unconfirmed" })
  | (HostIdentity & {
      kind: "receipt";
      operationId: string;
      state: "closed" | "purged";
      closedAt: number;
      purgedAt?: number;
      deleteOwnedShared?: boolean;
      projectIds?: string[];
      roomIds?: string[];
    });
export interface ReviewedHostRecord {
  reviewedAt: number;
  record: HostAccountRecord;
}
const hashPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a host JSON object");
  return value as Record<string, unknown>;
};
function ids(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 1000 ||
    !value.every((id) => typeof id === "string" && idPattern.test(id))
  )
    throw new Error(
      "Host record has invalid or excessive project/team identifiers",
    );
  return [...new Set(value as string[])];
}
function timestamp(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Host record has an invalid timestamp");
  return value;
}
export async function accountSubjectHash(subject: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(subject),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
export const hostRecordStorageKey = (subjectHash: string): string =>
  `galley.account.host-records.${subjectHash}`;

/** Preflight/null status need a host-added subject binding; closure receipts already carry it. */
export function parseHostAccountRecord(
  text: string,
  expectedSubjectHash: string,
): HostAccountRecord {
  if (new TextEncoder().encode(text).length > MAX_HOST_RECORD_BYTES)
    throw new Error("Host record exceeds 64 KiB");
  const value = object(JSON.parse(text));
  if (value.version !== 1) throw new Error("Unsupported host record version");
  if (
    !hashPattern.test(expectedSubjectHash) ||
    value.subjectHash !== expectedSubjectHash
  )
    throw new Error("This host record does not match the signed-in account");
  const identity: HostIdentity = {
    version: 1,
    subjectHash: expectedSubjectHash,
  };
  if ("preflight" in value) {
    const preflight = object(value.preflight);
    if (typeof preflight.closed !== "boolean")
      throw new Error("Host preflight is missing its account state");
    return {
      ...identity,
      kind: "preflight",
      shared: ids(preflight.shared),
      transferGroups: ids(preflight.transferGroups),
      closed: preflight.closed,
    };
  }
  if ("status" in value) {
    if (value.status === null)
      return { ...identity, kind: "status", state: "unconfirmed" };
    return parseHostAccountRecord(
      JSON.stringify(value.status),
      expectedSubjectHash,
    );
  }
  if (
    typeof value.operationId !== "string" ||
    !idPattern.test(value.operationId) ||
    (value.state !== "closed" && value.state !== "purged")
  )
    throw new Error("Host receipt has an invalid operation or state");
  const closedAt = timestamp(value.closedAt);
  const purgedAt =
    value.state === "purged" ? timestamp(value.purgedAt) : undefined;
  if (purgedAt !== undefined && purgedAt < closedAt)
    throw new Error("Host purge predates account closure");
  if (
    value.deleteOwnedShared !== undefined &&
    typeof value.deleteOwnedShared !== "boolean"
  )
    throw new Error("Invalid host shared-data consent record");
  return {
    ...identity,
    kind: "receipt",
    operationId: value.operationId,
    state: value.state,
    closedAt,
    ...(purgedAt !== undefined ? { purgedAt } : {}),
    ...(value.deleteOwnedShared !== undefined
      ? { deleteOwnedShared: value.deleteOwnedShared as boolean }
      : {}),
    ...(value.projectIds !== undefined
      ? { projectIds: ids(value.projectIds) }
      : {}),
    ...(value.roomIds !== undefined ? { roomIds: ids(value.roomIds) } : {}),
  };
}
export function hostRecordPayload(record: HostAccountRecord): object {
  if (record.kind === "preflight")
    return {
      version: 1,
      subjectHash: record.subjectHash,
      preflight: {
        shared: record.shared,
        transferGroups: record.transferGroups,
        closed: record.closed,
      },
    };
  if (record.kind === "status")
    return { version: 1, subjectHash: record.subjectHash, status: null };
  const { kind: _kind, ...payload } = record;
  return payload;
}
export function reviewHostAccountRecord(
  history: readonly ReviewedHostRecord[],
  record: HostAccountRecord,
  expectedSubjectHash: string,
  reviewedAt = Date.now(),
): ReviewedHostRecord[] {
  // Revalidate even a stale UI candidate before recording local review.
  const validated = parseHostAccountRecord(
    JSON.stringify(hostRecordPayload(record)),
    expectedSubjectHash,
  );
  timestamp(reviewedAt);
  if (validated.kind === "receipt") {
    for (const prior of history) {
      if (prior.record.kind !== "receipt") continue;
      if (prior.record.operationId !== validated.operationId)
        throw new Error(
          "This account already has a tracked closure operation. Ask the host to reconcile conflicting operation IDs.",
        );
      if (prior.record.closedAt !== validated.closedAt)
        throw new Error("Host receipts disagree on the closure time");
      if (prior.record.state === "purged" && validated.state === "closed")
        throw new Error(
          "An older closed receipt cannot replace a tracked purge receipt",
        );
    }
  }
  const same = JSON.stringify(validated);
  if (history.some((entry) => JSON.stringify(entry.record) === same))
    return [...history];
  return [...history, { reviewedAt, record: validated }].slice(
    -MAX_HOST_RECORDS,
  );
}
export function readReviewedHostRecords(
  text: string | null,
  expectedSubjectHash: string,
): ReviewedHostRecord[] {
  if (!text) return [];
  try {
    if (
      new TextEncoder().encode(text).length >
      MAX_HOST_RECORD_BYTES * MAX_HOST_RECORDS
    )
      return [];
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || value.length > MAX_HOST_RECORDS) return [];
    let history: ReviewedHostRecord[] = [];
    for (const entry of value) {
      const row = object(entry);
      const record = object(row.record) as unknown as HostAccountRecord;
      history = reviewHostAccountRecord(
        history,
        record,
        expectedSubjectHash,
        timestamp(row.reviewedAt),
      );
    }
    return history;
  } catch {
    return [];
  }
}
export function hostRecordSummary(record: HostAccountRecord): string {
  if (record.kind === "preflight")
    return `Host preflight: ${record.shared.length} shared personal items; ${record.transferGroups.length} teams require administration transfer; account ${record.closed ? "reported closed" : "reported open"}.`;
  if (record.kind === "status")
    return "Host reports no closure record. Closure and purge remain unconfirmed.";
  return `Host-reported ${record.state === "purged" ? "purge complete" : "account closed; purge not confirmed"} · operation ${record.operationId}.`;
}
