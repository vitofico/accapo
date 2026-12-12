import { it, expect } from "vitest";
import { verifyCandidatePdf } from "../apps/web/scripts/verify-pdf.mjs";
import { createNodeEngine } from "../apps/compile/src/engine.ts";

it("rejects older, truncated and unillustrated downloads using actual Typst PDFs", async () => {
  const engine = await createNodeEngine();
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  async function pdf(text) {
    const result = await engine.export({
      kind: "project",
      main: "/main.typ",
      files: [{ path: "/main.typ", text }],
      binaryFiles: [{ path: "/runtime.png", bytes }],
    });
    expect(result.ok).toBe(true);
    return result.pdf;
  }
  const first =
    '= Runtime candidate\n\nPersistent glyphs and an asset.\n\n#image("/runtime.png", width: 1cm)';
  const last =
    "\n\n#set page(width: 411pt, height: 553pt)\n= Final candidate revision\nPage two.";
  const final = await pdf(first + last);
  await verifyCandidatePdf(final);
  await expect(verifyCandidatePdf(await pdf(first))).rejects.toThrow();
  await expect(verifyCandidatePdf(final.subarray(0, 512))).rejects.toThrow();
  await expect(
    verifyCandidatePdf(await pdf("= No image" + last)),
  ).rejects.toThrow();
  await expect(
    verifyCandidatePdf(await pdf(first + last.replace("Final", "Early"))),
  ).rejects.toThrow();
}, 60_000);
