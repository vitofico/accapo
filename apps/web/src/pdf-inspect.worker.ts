import { inspectPdf } from "./pdf-submission.js";
import type { SubmissionProfile } from "@galley/shared";
import type { PdfInspection } from "./pdf-submission.js";
const scope = self as unknown as {
  onmessage:
    | ((event: {
        data: { bytes: Uint8Array; profile: SubmissionProfile };
      }) => void)
    | null;
  postMessage: (result: PdfInspection) => void;
};
scope.onmessage = ({ data }) => {
  void inspectPdf(data.bytes, data.profile).then((result) =>
    scope.postMessage(result),
  );
};
