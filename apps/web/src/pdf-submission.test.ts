import { expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { inspectPdf, DEFAULT_SUBMISSION_PROFILE } from "./pdf-submission.js";
import { emptyWorkbench, readWorkbench } from "./document-workbench.js";
import { validPortableWorkbench } from "@galley/collab";

it("inspects actual exported Typst PDF pages, geometry and embedded streams", async () => {
  const { createNodeEngine } = await import("../../compile/src/engine.js");
  const engine = await createNodeEngine();
  const exported = await engine.export(
    '#set page(paper: "a4")\nFirst page.\n#pagebreak()\n#set page(paper: "us-letter")\nSecond page.',
  );
  expect(exported.ok).toBe(true);
  expect(exported.pdf).not.toBeNull();
  const result = await inspectPdf(exported.pdf!, {
    ...DEFAULT_SUBMISSION_PROFILE,
    maxPages: 1,
    paper: "a4",
  });
  expect(result.pageCount).toBe(2);
  expect(result.checks.find((c) => c.name === "PDF page cap")).toMatchObject({
    status: "failed",
    pages: [2],
  });
  expect(result.checks.find((c) => c.name === "PDF paper size")).toMatchObject({
    status: "failed",
    pages: [2],
  });
  expect(
    result.checks.find((c) => c.name === "PDF embedded font streams"),
  ).toMatchObject({ status: "passed" });
}, 60_000);

it("identifies unembedded standard fonts by actual page without accessibility claims", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([612, 792]).drawText("Unembedded font", { font });
  const result = await inspectPdf(await doc.save(), {
    ...DEFAULT_SUBMISSION_PROFILE,
    paper: "letter",
  });
  expect(
    result.checks.find((c) => c.name === "PDF embedded font streams"),
  ).toMatchObject({ status: "failed", pages: [1] });
  expect(
    result.checks.find((c) => c.name.includes("accessibility")),
  ).toMatchObject({ status: "unavailable" });
});

it("retains a bounded profile through the portable workbench and rejects unknown fields", () => {
  const text = JSON.stringify({
    ...emptyWorkbench(),
    submissionProfile: DEFAULT_SUBMISSION_PROFILE,
  });
  expect(validPortableWorkbench(text)).toBe(true);
  expect(readWorkbench(text).submissionProfile).toEqual(
    DEFAULT_SUBMISSION_PROFILE,
  );
  expect(
    validPortableWorkbench(
      JSON.stringify({
        ...emptyWorkbench(),
        submissionProfile: { ...DEFAULT_SUBMISSION_PROFILE, apiKey: "private" },
      }),
    ),
  ).toBe(false);
  expect(
    validPortableWorkbench(
      JSON.stringify({
        ...emptyWorkbench(),
        submissionProfile: { ...DEFAULT_SUBMISSION_PROFILE, maxPages: 0 },
      }),
    ),
  ).toBe(false);
});

it("reports corrupt PDFs unavailable instead of using preview geometry", async () => {
  const result = await inspectPdf(
    new Uint8Array([1, 2, 3]),
    DEFAULT_SUBMISSION_PROFILE,
  );
  expect(result.pageCount).toBeNull();
  expect(result.checks[0]!.status).toBe("unavailable");
});
