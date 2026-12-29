import { prepareLatex, type ExportRequest } from "./export.js";

self.onmessage = ({ data }: MessageEvent<ExportRequest>) => {
  try {
    self.postMessage({ result: prepareLatex(data) });
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error
          ? error.message
          : "Could not convert the manuscript.",
    });
  }
};
