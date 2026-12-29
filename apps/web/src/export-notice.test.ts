import { describe, it, expect } from "vitest";
import { exportFailureNotice } from "./export-notice.js";

describe("exportFailureNotice (H4)", () => {
  it("names the failed format and reassures the work is safe", () => {
    for (const kind of ["PDF", "source bundle", "git repository", "PNG"] as const) {
      const msg = exportFailureNotice(kind);
      expect(msg).toContain(`Couldn't export the ${kind}`);
      expect(msg).toMatch(/safe and unchanged/i);
    }
  });
});
