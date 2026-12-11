/** Portable, user-authored PDF submission requirements. No device metadata. */
export interface SubmissionProfile {
  maxPages: number;
  paper: "any" | "a4" | "letter";
  maxBytes: number;
  requireEmbeddedFonts: boolean;
}
