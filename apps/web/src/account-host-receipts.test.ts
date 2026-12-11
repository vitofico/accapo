import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  accountSubjectHash,
  hostRecordPayload,
  hostRecordSummary,
  parseHostAccountRecord,
  readReviewedHostRecords,
  reviewHostAccountRecord,
} from "./account-host-receipts.js";
const subject = "oidc:example-stable-user";
const subjectHash = createHash("sha256").update(subject).digest("hex");
const receipt = (state = "closed", operationId = "owner-request-1") => ({
  version: 1,
  subjectHash,
  operationId,
  state,
  closedAt: 100,
  ...(state === "purged" ? { purgedAt: 200 } : {}),
});
describe("owner review of host lifecycle records", () => {
  it("matches the existing service's exact UTF-8 SHA-256 subject binding", async () => {
    expect(await accountSubjectHash(subject)).toBe(subjectHash);
  });
  it("accepts bound preflight and shows concrete sharing/transfer blockers", () => {
    const record = parseHostAccountRecord(
      JSON.stringify({
        version: 1,
        subjectHash,
        preflight: {
          shared: ["project-1"],
          transferGroups: ["team-1"],
          closed: false,
        },
      }),
      subjectHash,
    );
    expect(hostRecordSummary(record)).toContain("1 teams require");
    expect(record.kind === "preflight" && record.transferGroups).toEqual([
      "team-1",
    ]);
  });
  it("requires subject-bound host preflight rather than guessing ownership", () => {
    expect(() =>
      parseHostAccountRecord(
        JSON.stringify({ shared: [], transferGroups: [], closed: false }),
        subjectHash,
      ),
    ).toThrow();
    expect(() =>
      parseHostAccountRecord(JSON.stringify(receipt()), "a".repeat(64)),
    ).toThrow("does not match");
  });
  it("tracks the existing closed-to-purged receipt sequence and preserves the operation", () => {
    const closed = parseHostAccountRecord(
      JSON.stringify(receipt()),
      subjectHash,
    );
    const purged = parseHostAccountRecord(
      JSON.stringify(receipt("purged")),
      subjectHash,
    );
    const history = reviewHostAccountRecord(
      reviewHostAccountRecord([], closed, subjectHash, 300),
      purged,
      subjectHash,
      400,
    );
    expect(history).toHaveLength(2);
    expect(hostRecordSummary(purged)).toContain("Host-reported purge complete");
    expect(
      readReviewedHostRecords(JSON.stringify(history), subjectHash),
    ).toEqual(history);
  });
  it("rejects stale candidates from another signed-in identity at local review", () => {
    const record = parseHostAccountRecord(
      JSON.stringify(receipt()),
      subjectHash,
    );
    expect(() => reviewHostAccountRecord([], record, "b".repeat(64))).toThrow(
      "does not match",
    );
  });
  it("rejects conflicting operations, timestamps and backwards receipt replacement", () => {
    const purged = parseHostAccountRecord(
      JSON.stringify(receipt("purged")),
      subjectHash,
    );
    const history = reviewHostAccountRecord([], purged, subjectHash);
    expect(() =>
      reviewHostAccountRecord(
        history,
        parseHostAccountRecord(JSON.stringify(receipt()), subjectHash),
        subjectHash,
      ),
    ).toThrow("older closed");
    expect(() =>
      reviewHostAccountRecord(
        history,
        parseHostAccountRecord(
          JSON.stringify(receipt("purged", "other-op")),
          subjectHash,
        ),
        subjectHash,
      ),
    ).toThrow("conflicting operation");
    expect(() =>
      parseHostAccountRecord(
        JSON.stringify({ ...receipt("purged"), purgedAt: 99 }),
        subjectHash,
      ),
    ).toThrow("predates");
  });
  it("does not interpret null status as a completed or pending request", () => {
    const record = parseHostAccountRecord(
      JSON.stringify({ version: 1, subjectHash, status: null }),
      subjectHash,
    );
    expect(record).toMatchObject({ kind: "status", state: "unconfirmed" });
    expect(hostRecordSummary(record)).toContain("remain unconfirmed");
  });
  it("drops malformed stored history and deduplicates explicitly reviewed records", () => {
    expect(readReviewedHostRecords("broken", subjectHash)).toEqual([]);
    const record = parseHostAccountRecord(
      JSON.stringify(receipt()),
      subjectHash,
    );
    const history = reviewHostAccountRecord([], record, subjectHash, 300);
    expect(
      reviewHostAccountRecord(history, record, subjectHash, 400),
    ).toHaveLength(1);
    expect(
      readReviewedHostRecords(JSON.stringify(history), "b".repeat(64)),
    ).toEqual([]);
  });
  it("bounds input and identifiers and stores only recognized receipt fields", () => {
    expect(() =>
      parseHostAccountRecord(" ".repeat(65_537), subjectHash),
    ).toThrow("64 KiB");
    expect(() =>
      parseHostAccountRecord(
        JSON.stringify({ ...receipt(), operationId: "../bad" }),
        subjectHash,
      ),
    ).toThrow("invalid operation");
    const record = parseHostAccountRecord(
      JSON.stringify({ ...receipt(), ignoredSecret: "must not be retained" }),
      subjectHash,
    );
    expect(JSON.stringify(hostRecordPayload(record))).not.toContain(
      "ignoredSecret",
    );
  });
});
