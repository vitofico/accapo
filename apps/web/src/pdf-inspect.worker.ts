import { inspectPdf } from "./pdf-submission.js";
import type { SubmissionProfile } from "@galley/shared";
import type { PdfInspection } from "./pdf-submission.js";
const scope = self as unknown as {
  onmessage:
    | ((event: {
        data: { bytes: Uint8Array; profile: SubmissionProfile; anonymous:boolean };
      }) => void)
    | null;
  postMessage: (result: PdfInspection) => void;
};
scope.onmessage = ({ data }) => {
  void inspectPdf(data.bytes, data.profile,data.anonymous).then((result) =>
    scope.postMessage(result),
  );
};
