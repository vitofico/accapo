import type { SubmissionProfile } from "@galley/shared";
import type { PdfInspection } from "./pdf-submission.js";
/** Keep parser work off the typing thread; the original export remains intact. */
export function inspectPdfInWorker(
  bytes: Uint8Array,
  profile: SubmissionProfile,
): Promise<PdfInspection> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./pdf-inspect.worker.ts", import.meta.url),
      { type: "module" },
    );
    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      finish();
      reject(new Error("PDF inspection timed out."));
    }, 15_000);
    worker.onmessage = (event: MessageEvent<PdfInspection>) => {
      finish();
      resolve(event.data);
    };
    worker.onerror = () => {
      finish();
      reject(new Error("PDF inspection is unavailable."));
    };
    const copy = bytes.slice();
    worker.postMessage({ bytes: copy, profile }, [copy.buffer]);
  });
}
