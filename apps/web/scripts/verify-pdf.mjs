import assert from "node:assert/strict";
import { PDFDocument, PDFDict, PDFName, PDFRawStream } from "pdf-lib";

// Inspect the downloaded artifact without calling Accapo's own submission checker.
export async function verifyCandidatePdf(bytes) {
  assert.match(
    Buffer.from(bytes.subarray(-128)).toString("latin1"),
    /startxref\s+\d+\s+%%EOF\s*$/,
  );
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  assert.equal(pages.length, 2);
  const [first, last] = pages;
  assert.notEqual(first.getWidth(), last.getWidth());
  assert.equal(Math.round(last.getWidth()), 411);
  assert.equal(Math.round(last.getHeight()), 553);
  const seen = new Set();
  function hasImage(resources) {
    const objects = resources?.lookup(PDFName.of("XObject"));
    if (!(objects instanceof PDFDict) || seen.has(objects)) return false;
    seen.add(objects);
    for (const key of objects.keys()) {
      const stream = objects.lookup(key);
      if (!(stream instanceof PDFRawStream)) continue;
      if (
        stream.dict.get(PDFName.of("Subtype")) === PDFName.of("Image") &&
        stream.getContentsSize() > 0
      )
        return true;
      if (hasImage(stream.dict.lookup(PDFName.of("Resources")))) return true;
    }
    return false;
  }
  assert.ok(
    hasImage(first.node.Resources()),
    "first page has no embedded image",
  );
  // Typst writes the visible headings into its document outline in source order.
  const outlines = doc.catalog.lookup(PDFName.of("Outlines"), PDFDict);
  const end = outlines.lookup(PDFName.of("Last"), PDFDict);
  assert.equal(
    end.lookup(PDFName.of("Title")).decodeText(),
    "Final candidate revision",
  );
}
