import type { SubmissionProfile } from "@galley/shared";
import {MAX_INSPECT_BYTES,pdfUnavailable} from "./pdf-submission.js";
import type { PdfInspection } from "./pdf-submission.js";
/** Keep parser work off the typing thread; the original export remains intact. */
export function inspectPdfInWorker(
  bytes: Uint8Array,
  profile: SubmissionProfile,
  anonymous=false,
): Promise<PdfInspection> {
  if(bytes.byteLength>MAX_INSPECT_BYTES)return Promise.resolve(pdfUnavailable(bytes.byteLength,profile,"PDF exceeds the 64 MiB inspection limit."));
  return new Promise<PdfInspection>((resolve, reject) => {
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
    worker.postMessage({ bytes: copy, profile, anonymous }, [copy.buffer]);
  }).catch(()=>pdfUnavailable(bytes.byteLength,profile,"PDF parser unavailable or timed out."));
}
