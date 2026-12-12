import type { PDFDict as PdfDictionary } from "pdf-lib";
import type { SubmissionProfile } from "@galley/shared";
import type { PreflightCheck } from "./render-preflight.js";
export const DEFAULT_SUBMISSION_PROFILE: SubmissionProfile = {
  maxPages: 10,
  paper: "any",
  maxBytes: 20 * 1024 * 1024,
  requireEmbeddedFonts: true,
};
export interface PdfCheck extends PreflightCheck {
  pages?: number[];
}
export interface PdfInspection {
  bytes: number;
  pageCount: number | null;
  checks: PdfCheck[];
}

export const MAX_INSPECT_BYTES = 64 * 1024 * 1024;
function sizeCheck(bytes:number,profile:SubmissionProfile): PdfCheck {
  return {name:"PDF file size",status:bytes<=profile.maxBytes?"passed":"failed",
    detail:bytes+" bytes · maximum "+profile.maxBytes+" bytes."};
}
export function pdfUnavailable(bytes:number,profile:SubmissionProfile,detail:string):PdfInspection{
  return {bytes,pageCount:null,checks:[{name:"Exported PDF structure",status:"unavailable",detail},sizeCheck(bytes,profile)]};
}

/** Actual exported bytes, parsed locally. Unknown constructs never earn a pass.
 * Page size checks inspect MediaBox plus rotation. Fonts inspect resource
 * dictionaries including form XObjects, not glyph coverage or accessibility. */
export async function inspectPdf(
  bytes: Uint8Array,
  profile: SubmissionProfile,
  anonymous=false,
): Promise<PdfInspection> {
  const unavailable=(detail:string)=>pdfUnavailable(bytes.byteLength,profile,detail);
  if(bytes.byteLength>MAX_INSPECT_BYTES)return unavailable("PDF exceeds the 64 MiB inspection limit.");
  try {
    const { PDFDocument, PDFDict, PDFName, PDFArray, PDFStream } =
      await import("pdf-lib");
    const doc = await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: true,
    });
    const pages = doc.getPages();
    if (!pages.length) return unavailable("The PDF has no inspectable pages.");
    const checks: PdfCheck[] = [
      {
        name: "PDF page cap",
        status: pages.length <= profile.maxPages ? "passed" : "failed",
        detail: `${pages.length} pages; maximum ${profile.maxPages}.`,
        pages: pages.map((_, i) => i + 1).filter((n) => n > profile.maxPages),
      },
      sizeCheck(bytes.byteLength,profile),
    ];
    if(anonymous){
      const author=doc.getAuthor()?.trim();
      checks.push({name:"PDF Author property",status:author?"failed":"passed",detail:author?
        "Author field populated. Remove the author from #set document or the template and export again.":
        "No author found in document properties. Check the visible text and other metadata separately."});
      if(doc.catalog.has(PDFName.of("Metadata")))checks.push({name:"Additional PDF metadata",status:"unavailable",detail:"Embedded metadata stream needs separate review. This check cannot establish anonymity."});
    }
    if (profile.paper !== "any") {
      const target = profile.paper === "a4" ? [595.28, 841.89] : [612, 792];
      const wrong = pages.flatMap((page, i) => {
        const size = page.getSize();
        const rotated = Math.abs(page.getRotation().angle % 180) === 90;
        const [w, h] = rotated
          ? [size.height, size.width]
          : [size.width, size.height];
        return Math.abs(w! - target[0]!) < 1 && Math.abs(h! - target[1]!) < 1
          ? []
          : [i + 1];
      });
      checks.push({
        name: "PDF paper size",
        status: wrong.length ? "failed" : "passed",
        detail: `MediaBox and rotation checked against ${profile.paper.toUpperCase()} portrait (1 pt tolerance).`,
        pages: wrong,
      });
    }
    if (profile.requireEmbeddedFonts) {
      const missing: number[] = [];
      const unknown: number[] = [];
      type Dict = PdfDictionary;
      const fontEmbedded = (font: Dict, depth = 0): boolean | null => {
        if (depth > 8) return null;
        const subtype = font.lookup(PDFName.of("Subtype"));
        if (subtype instanceof PDFName && subtype.decodeText() === "Type3")
          return null;
        const descendants = font.lookup(PDFName.of("DescendantFonts"));
        if (descendants instanceof PDFArray) {
          const states = Array.from({ length: descendants.size() }, (_, i) => {
            const child = descendants.lookup(i);
            return child instanceof PDFDict
              ? fontEmbedded(child, depth + 1)
              : null;
          });
          return !states.length
            ? null
            : states.includes(false)
              ? false
              : states.includes(null)
                ? null
                : true;
        }
        const descriptor = font.lookup(PDFName.of("FontDescriptor"));
        if (!(descriptor instanceof PDFDict)) return false;
        return ["FontFile", "FontFile2", "FontFile3"].some(
          (key) => descriptor.lookup(PDFName.of(key)) instanceof PDFStream,
        );
      };
      pages.forEach((page, i) => {
        const seen = new Set<Dict>();
        let failed = false;
        let unsupported = false;
        const visit = (resources: Dict | undefined, depth: number) => {
          if (!resources || seen.has(resources)) return;
          if (depth > 32) {
            unsupported = true;
            return;
          }
          seen.add(resources);
          const fonts = resources.lookup(PDFName.of("Font"));
          if (fonts instanceof PDFDict)
            for (const key of fonts.keys()) {
              const font = fonts.lookup(key);
              const state = font instanceof PDFDict ? fontEmbedded(font) : null;
              if (state === false) failed = true;
              if (state === null) unsupported = true;
            }
          const objects = resources.lookup(PDFName.of("XObject"));
          if (objects instanceof PDFDict)
            for (const key of objects.keys()) {
              const object = objects.lookup(key);
              if (object instanceof PDFStream) {
                const nested = object.dict.lookup(PDFName.of("Resources"));
                if (nested instanceof PDFDict) visit(nested, depth + 1);
              }
            }
        };
        visit(page.node.Resources(), 0);
        if (failed) missing.push(i + 1);
        else if (unsupported) unknown.push(i + 1);
      });
      checks.push({
        name: "PDF embedded font streams",
        status: missing.length
          ? "failed"
          : unknown.length
            ? "unavailable"
            : "passed",
        detail: missing.length
          ? "Font resources without embedded font streams were found."
          : unknown.length
            ? "Type 3 or unsupported font resources require a specialist checker."
            : "All inspected page/form font resources have embedded streams; glyph coverage is not verified.",
        pages: missing.length ? missing : unknown,
      });
    }
    checks.push({
      name: "PDF accessibility and external submission rules",
      status: "unavailable",
      detail:
        "Tag structure, reading order, glyph coverage, PDF/A, PDF/UA and publisher-specific rules are not certified.",
    });
    return { bytes: bytes.byteLength, pageCount: pages.length, checks };
  } catch {
    return unavailable(
      "The exported PDF could not be inspected (invalid, encrypted or unsupported). No compliance claim is made.",
    );
  }
}
