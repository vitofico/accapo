import { it, expect, vi } from "vitest";
import { CollabProject, type ProjectSnapshot } from "@galley/collab";
import { encodeRelativePosition } from "yjs";
import { relativePosition } from "./editor-session.js";
import { locateStop } from "./components/ReadingTrail.js";
import { accumulateUsage, formatUsage } from "./cost-estimate.js";
import { conversationContext, refineRange } from "./agent-context.js";
import {
  saveSessions,
  loadSessions,
  makeMessage,
} from "./components/agent-sessions.js";
import { changedProtectedText, auditTitle } from "./agent-review-policy.js";
import { study, exercises, ratedCost } from "./model-study.js";
import { portableDigest } from "./portable-receipt.js";
import { templateCopy } from "./template-shelf.js";
import { variant, venueStatus } from "./venue.js";
import { DEFAULT_SUBMISSION_PROFILE } from "./pdf-submission.js";

it("keeps a contiguous Unicode suffix including exact boundaries", () => {
  for (let n = 0; n <= 4000; n++) {
    const parts = [
      "old",
      "a".repeat(n),
      "🦉".repeat(2000),
      "b".repeat(4000),
      "c".repeat(4000),
    ];
    const kept = conversationContext(
      parts.map((text, at) => ({ role: "user", id: String(at), at, text })),
    );
    const full = parts
      .join("")
      .slice(-12000)
      .replace(/^[\uDC00-\uDFFF]/u, "");
    if (kept.map((x) => x.content).join("") !== full)
      throw Error("Length " + n);
  }
  expect(
    conversationContext(
      [1, 2, 3, 4].map((at) =>
        makeMessage({ role: "user", at, text: "a".repeat(4000) }),
      ),
    ),
  ).toHaveLength(3);
});
it("accepts only a unique retained envelope around a nonempty refined passage", () => {
  expect(refineRange("ABCDE", "ABdraftDE", { from: 2, to: 3 })).toEqual({
    from: 2,
    to: 7,
    text: "draft",
  });
  for (const s of ["XBCDE", "ABDE", "ABCDA"])
    expect(refineRange("ABCDE", s, { from: 2, to: 3 })).toBeNull();
});
it("distinguishes a failed storage write or removal from a successful retry", () => {
  const state = loadSessions(null, "p");
  const storage = {
    getItem: () => null,
    setItem: vi.fn(() => {
      throw Error();
    }),
    removeItem: vi.fn(() => {
      throw Error();
    }),
  };
  expect(saveSessions(storage, "p", state)).toBe(false);
  const empty = { ...state, sessions: [] };
  expect(saveSessions(storage, "p", empty)).toBe(false);
  expect(saveSessions({ ...storage, removeItem: vi.fn() }, "p", empty)).toBe(
    true,
  );
});
it("routes literal protected changes to review", () => {
  const s = "Count -2.0 kg, $x^2$ @foo";
  expect(changedProtectedText(s, s.replace("Count", "Mass"))).toEqual([]);
  for (const pair of [
    ["-", ""],
    ["^2", "^3"],
    ["@foo", "@bar"],
  ] as const)
    expect(
      changedProtectedText(s, s.replace(pair[0], pair[1])).length,
    ).toBeGreaterThan(0);
});
it("combines measured and estimated charges while keeping quoted rates optional", () => {
  const u = accumulateUsage([
    { type: "usage", inputTokens: 100, outputTokens: 10, totalTokens: 110 },
    {
      type: "usage",
      estimated: true,
      inputTokens: 110,
      outputTokens: 30,
      totalTokens: 140,
    },
  ]);
  expect(formatUsage(u)).toContain("110 reported");
  expect(u.totalTokens).toBe(250);
  expect(ratedCost(210, 40, "2", "4", "2026-01-01")).toBeCloseTo(0.00058, 8);
  expect(ratedCost(210, 40, "", "4", "2026-01-01")).toBeNull();
});
it("contacts one requested fake per sample and labels unknown totals", async () => {
  for (const [name, text] of [
    ["a", exercises[1].expected],
    ["b", "Result is $10^(-2)$."],
  ] as const) {
    const step = vi.fn(async () => ({
      text,
      toolCalls: [],
      ...(name === "a" ? { usage: { totalTokens: 17 } } : {}),
    }));
    const r = await study(
      { config: { model: name }, step } as never,
      1,
      new AbortController().signal,
    );
    expect(step).toHaveBeenCalledOnce();
    expect(r.usage).toBe(name === "a" ? 17 : undefined);
    expect(r.status).toContain(name === "a" ? "Exact" : "Changed");
  }
});
it("follows a relative stop through edits and retires a deleted file", () => {
  const p = new CollabProject();
  const author = { userId: "test", name: "tester", kind: "human" } as const;
  const [id] = p.seedIfPristine(
    [{ path: "/main.typ", text: "A line" }],
    "/main.typ",
    author,
  )!;
  const text = p.fileText(id!)!;
  const stop = {
    name: "one",
    fileId: id!,
    position: Array.from(encodeRelativePosition(relativePosition(text, 2))),
  };
  text.insert(0, "prefix ");
  expect(locateStop(p, stop)).toBe(9);
  p.delete(id!, author);
  expect(locateStop(p, stop)).toBeNull();
});
it("uses file contents rather than a mount-local revision when checking backups", async () => {
  const s: ProjectSnapshot = {
    files: [{ fileId: "a", path: "/main.typ", deleted: false, text: "A" }],
    mainFileId: "a",
    duplicatePaths: [],
  };
  const first = await portableDigest(s);
  s.files[0]!.text = "B";
  expect(await portableDigest(s)).not.toBe(first);
});
it("never includes hidden metadata or unchecked files in the reusable copy", () => {
  const input = {
    kind: "project" as const,
    main: "/main.typ",
    files: [
      "/main.typ",
      "/.galley/instructions",
      "/journal-format.typ",
      "/private.typ",
    ].map((path) => ({ path, text: "old" })),
    binaryFiles: [{ path: "/font.ttf", bytes: new Uint8Array([5]) }],
  };
  const copied = templateCopy(
    input,
    new Set(["/main.typ", "/.galley/instructions", "/font.ttf"]),
    "prompt",
  );
  expect(copied.files).toEqual([{ path: "/main.typ", text: "prompt" }]);
  expect(copied.binaryFiles).toEqual(input.binaryFiles);
  expect(variant(input, "sensors").files[2]?.text).toContain("sensors");
  expect(input.files.every((f) => f.text === "old")).toBe(true);
  expect(venueStatus(undefined)).toContain("unknown");
  expect(
    venueStatus(
      {
        version: 1,
        name: "Local",
        source: "https://example.org",
        date: "2020-01-01",
        profile: DEFAULT_SUBMISSION_PROFILE,
      },
      Date.parse("2026-01-01"),
    ),
  ).toContain("Check");
});

it("never restores a private audit title on a visibility change", () => {
  expect(auditTitle("marker", true, false)).toBe("Private AI edit");
  expect(auditTitle("marker", false, true)).toBe("Private AI edit");
  expect(auditTitle("marker", false, false)).toBe("marker");
});

it("protects only selected exact literals and refuses ambiguous matches", () => {
  const base = "Dose -2 kg, $x^2$ @ref and 4.";
  const selected = ["-2 kg", "$x^2$", "@ref"];
  expect(changedProtectedText(base, base.replace("4", "5"), selected)).toEqual([]);
  for (const [from,to] of [["-2","2"], ["^2","^3"], ["@ref","@other"]] as const)
    expect(changedProtectedText(base, base.replace(from,to), selected)).toContain("selected values");
  expect(changedProtectedText(base + " @ref", base, selected)).toContain("ambiguous protected values");
  expect(changedProtectedText(
    "Dose 2 kg. Placebo 3 kg.", "Dose 3 kg. Placebo 2 kg.", ["2 kg"],
  )).toContain("selected values");
});
