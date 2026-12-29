import { createHash } from "node:crypto";
import type { ToolSink } from "../catalog.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { exportDocumentDefinition } from "../version-export.js";
import { CompileSizeError, MAX_EXPORT_PDF_BYTES } from "../compile-client.js";
import { jsonResult } from "../read-tools.js";
import { resolveHostedAssets } from "./compile-assets.js";
import type { HostedToolDeps } from "./tools.js";

/** Only an inline MCP resource crosses the connector. No download URL or server-side file. */
export function registerHostedExport(
  server: ToolSink,
  deps: HostedToolDeps,
): void {
  server.registerTool(
    "export_document",
    exportDocumentDefinition.hosted,
    async ({ project }): Promise<CallToolResult> => {
      const denied = () =>
        jsonResult({
          status: "access_unavailable",
          message:
            "This access token cannot reach the project. Call list_projects to see the projects it can.",
        });
      const tooLarge = () =>
        jsonResult({
          status: "too_large",
          message:
            "Export exceeds the compiler request or response limit. Use the browser for PDFs above 4 MiB.",
        });
      try {
        const current = async () =>
          (await deps.listProjects()).find((p) => p.projectId === project);
        const grant = await current();
        if (!grant) return denied();
        const { roomId, connectedAtMs } = grant;
        const service = deps.compileService;
        if (!service?.export)
          return jsonResult({
            status: "not_configured",
            message:
              "This server cannot make PDFs. Ask the user to export the PDF from Accapo in the browser.",
          });
        const authorized = deps.stillAuthorized;
        if (!authorized) return denied();
        return await deps.withProject<CallToolResult>(
          roomId,
          async (replica) => {
            const revision = replica.revision();
            const view = replica.previewSnapshot();
            if (!view)
              return jsonResult({
                status: "incomplete_inputs",
                message: "Cannot read a complete bounded project.",
              });
            const input = replica.toProjectInput(view);
            if (!input)
              return jsonResult({
                status: "incomplete_inputs",
                message: "Check the main file and duplicate paths.",
              });
            const prepared = await resolveHostedAssets(
              input,
              view.binaryFiles ?? [],
              roomId,
              deps.readAsset,
            );
            if (!prepared.ok)
              return jsonResult({
                status: prepared.status,
                message:
                  "Some project assets could not be read. Ask the user to add the files in missing again, then export.",
                missing: prepared.missing.slice(0, 20),
              });
            const pdf = await service.export!(prepared.input);
            if (!pdf)
              return jsonResult({
                status: "compile_failed",
                message:
                  "The document has errors, so no PDF was made. Call compile for diagnostics.",
                nextAction: "Call compile for diagnostics.",
              });
            if (pdf.byteLength > MAX_EXPORT_PDF_BYTES) return tooLarge();
            const bytes = Buffer.from(pdf);
            if (
              !bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
              !/%%EOF\s*$/.test(bytes.subarray(-128).toString("latin1"))
            )
              return jsonResult({
                status: "invalid_pdf",
                message:
                  "The compile service returned an incomplete PDF. Export again. If that fails, ask the user to export from Accapo in the browser.",
              });

            // Both account access and the exact project connection may have changed
            // while the compile service worked. Do not send an obsolete artifact.
            const latest = await current();
            if (
              latest?.roomId !== roomId ||
              latest.connectedAtMs !== connectedAtMs ||
              !(await authorized())
            )
              return denied();
            if (revision !== replica.revision())
              return jsonResult({
                status: "stale_export",
                message:
                  "The project changed while the PDF was being made. Export again once the edits settle.",
                nextAction: "The project changed. Export again.",
              });
            const hash = createHash("sha256").update(bytes).digest("hex");
            const mime = "application/pdf";
            const data = { status: "exported", hash, size: bytes.length, mime };
            return {
              structuredContent: data,
              content: [
                ...jsonResult(data).content,
                {
                  type: "resource",
                  resource: {
                    uri: "urn:sha256:" + hash,
                    mimeType: mime,
                    blob: bytes.toString("base64"),
                  },
                },
              ],
            };
          },
        );
      } catch (error) {
        // Transport failures may include document text or capability-bearing URLs.
        return error instanceof CompileSizeError
          ? tooLarge()
          : jsonResult({
              status: "export_unavailable",
              message:
                "The project or the compile service did not answer. Export again in a moment.",
            });
      }
    },
  );
}
