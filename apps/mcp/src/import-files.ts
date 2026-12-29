import { z } from "zod";
import { markdownToTypst, latexToTypst } from "@galley/agent";
import {
  FILE_PROPOSAL_LIMITS,
  fileProposalSizeViolation,
  type FileProposalOp,
} from "@galley/collab";
import { claimPath, refuseLivePath } from "./propose-build.js";
import { utf8ByteLength, type ToolSurface } from "./surface.js";

const maxSourceBytes = 512 * 1024;
const importSchema = z.object({
  project: z.string().min(1).max(256),
  request: z.string().trim().min(1).max(FILE_PROPOSAL_LIMITS.maxRequestChars),
  files: z
    .array(
      z
        .object({
          path: z.string().min(1).max(FILE_PROPOSAL_LIMITS.maxPathChars),
          format: z.enum(["text", "markdown", "latex"]).optional(),
          text: z.string().max(maxSourceBytes),
        })
        .strict(),
    )
    .min(1)
    .max(FILE_PROPOSAL_LIMITS.maxOps),
});
export const importFilesTool = {
  title: "Import text files for human review",
  description:
    "Create new files in one pending review, even in Auto. Supply inline text and unused absolute project destinations. Use format markdown or latex to convert into a .typ destination. Default text preserves source verbatim. Maximum 512 KiB combined. No local paths, archive extraction, binary uploads or overwrites. Check conversion warnings and use preview_changes with the returned proposalId.",
  inputSchema: importSchema.shape,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
};
type ImportArgs = z.infer<typeof importSchema>;

export function prepareImport(
  surface: ToolSurface,
  { files, request }: ImportArgs,
) {
  const seen = new Set<string>();
  let remaining = maxSourceBytes;
  for (const { path, format = "text", text } of files) {
    const refusal = claimPath(seen, path) ?? refuseLivePath(surface, path);
    if (refusal) return { refusal };
    if (format !== "text" && !/\.typ$/i.test(path))
      return {
        refusal: {
          status: "invalid_destination",
          path,
          message: "Converted files need a .typ destination.",
        },
      };
    const nul = text.includes("\u0000");
    if (nul || text !== Buffer.from(text).toString())
      return {
        refusal: {
          status: "invalid_text",
          path,
          message: nul
            ? "The text contains a NUL character. Remove it, then import again."
            : "The text contains broken Unicode (half of a surrogate pair). Read the source again as UTF-8, then import again.",
        },
      };
    if ((remaining -= utf8ByteLength(text)) < 0)
      return {
        refusal: {
          status: "import_too_large",
          message: "Import at most 512 KiB of UTF-8 text at a time.",
        },
      };
  }
  const warnings: { path: string; kind: string; line: number }[] = [];
  let warningCount = 0;
  const ops: FileProposalOp[] = [];
  for (const { path, format = "text", text } of files) {
    let proposedText = text;
    try {
      const converted =
        format === "markdown"
          ? markdownToTypst(text)
          : format === "latex"
            ? latexToTypst(text, { math: true })
            : null;
      if (converted) {
        proposedText = converted.typst;
        const report =
          "unmapped" in converted ? converted.unmapped : converted.unconverted;
        warningCount += report.length;
        for (const { kind, line } of report.slice(0, 20 - warnings.length))
          warnings.push({ path, kind, line });
      }
    } catch {
      return {
        refusal: {
          status: "conversion_failed",
          path,
          message:
            "The text could not be converted to Typst. Correct the source, or import it unconverted with format text.",
        },
      };
    }
    ops.push({ kind: "create", path, baseText: "", proposedText, blocks: [] });
  }
  const input = { request, ops };
  const violation = fileProposalSizeViolation(input);
  if (violation)
    return { refusal: { status: "proposal_too_large", message: violation } };
  return {
    input,
    identity: {
      reviewRequired: true,
      paths: files.map((f) => f.path),
      warningCount,
      warnings,
      warningsTruncated: warningCount > warnings.length,
    },
  };
}
