import { describe, it, expect } from "vitest";
import { CollabProject, sha256Hex } from "@galley/collab";
import type { ProjectInput, RenderResult } from "@galley/shared";
import { rehearse } from "./recovery-rehearsal.js";
import { buildRecoveryBackup } from "./project-backup.js";
import { indexProofText } from "./proposal-change-location.js";
import { compareLayoutAnchors } from "./layout-migration.js";

const author = { kind: "human", userId: "tester" } as const;
function project(text = "Sample") {
  const live = new CollabProject();
  const id = live.create("/main.typ", text, author);
  live.setMain(id, author);
  return live;
}
function svg(text = "Sample", width = 300) {
  return (
    '<svg class="typst-doc"><g class="typst-page" data-page-width="' +
    width +
    '" data-page-height="500" transform="translate(0,0)">' +
    '<g transform="translate(70.866,20)"><g class="typst-text" transform="scale(0.0154,-0.0154)"><g transform="scale(16,-16)"><foreignObject x="0" y="-55.88" width="100" height="62.50"><h5:div class="tsel">' +
    text +
    "</h5:div></foreignObject></g></g></g></g></svg>"
  );
}
const result: RenderResult = {
  ok: true,
  diagnostics: [],
  durationMs: 1,
  pages: [{ index: 0, svg: svg(), widthPt: 300, heightPt: 500 }],
};

describe("rehearsing an archive", () => {
  it("reads actual tar bytes, preserves the live project and compares geometry and text", async () => {
    const live = project();
    const view = live.snapshot();
    const { bytes } = await buildRecoveryBackup(view, async () => undefined);
    const report = await rehearse(bytes, view, svg(), async (input) => {
      expect(input).toMatchObject({ files: [{ text: "Sample" }] });
      return result;
    });
    expect(report.issues).toEqual([]);
    expect(live.snapshot()).toEqual(view);
    const changed = await rehearse(
      bytes,
      view,
      svg("Changed", 400),
      async () => result,
    );
    expect(changed.issues).toEqual([
      "Page 1 has different dimensions.",
      "Page 1 has different extracted text.",
    ]);
  });
  it("names the missing font and the file requiring packages, even if a fallback rendered", async () => {
    const live = project('#import "@preview/example:1.0.0"\nSample');
    const { bytes } = await buildRecoveryBackup(
      live.snapshot(),
      async () => undefined,
    );
    live.createBinary(
      "/private.otf",
      {
        type: "binary",
        hash: await sha256Hex(new Uint8Array([0])),
        size: 1,
        mime: "font/otf",
      },
      author,
    );
    const report = await rehearse(
      bytes,
      live.snapshot(),
      svg(),
      async () => result,
    );
    expect(report.issues.join(" ")).toContain(
      "Missing or different font /private.otf",
    );
    expect(report.issues.join(" ")).toMatch(
      /package resolution unavailable for .*main\.typ/,
    );
  });
});

function proof(figurePage: number, duplicate = false) {
  const proof = indexProofText(
    Array.from({ length: 50 }, (_, page) => ({
      page,
      rect: { x: 10, y: 10, width: 10, height: 20 },
      text:
        page + 1 === figurePage || (duplicate && page === 0)
          ? "Figure 1. Rainfall"
          : page === 1
            ? "Contents"
            : "Page " + page,
    })),
  );
  return { proof, result: { ...result, pageCount: 50 } };
}
const input: ProjectInput = {
  kind: "project",
  main: "/main.typ",
  files: [
    {
      path: "/main.typ",
      text: "= Contents\n#figure(\n  rect(), caption: [Rainfall],\n) <fig-rain>",
    },
  ],
};
describe("frozen layout comparison", () => {
  it("identifies both sides of a moved labeled figure in fifty pages", () => {
    const original = proof(23),
      moved = proof(24);
    expect(compareLayoutAnchors(input, input, original, moved)).toMatchObject({
      moved: [{ key: "<fig-rain>", from: 23, to: 24 }],
      unresolved: [],
    });
    expect(
      compareLayoutAnchors(input, input, original, proof(23)).moved,
    ).toEqual([]);
  });
  it("does not claim ambiguous movement and isolates new overflow diagnostics", () => {
    const duplicate = proof(24, true);
    duplicate.result.diagnostics = [
      { severity: "warning", message: "content overflows" },
    ];
    expect(
      compareLayoutAnchors(input, input, proof(23), duplicate),
    ).toMatchObject({
      moved: [],
      unresolved: ["<fig-rain>"],
      overflow: ["content overflows"],
    });
  });
});
