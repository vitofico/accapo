/** Portable, user-authored PDF submission requirements. No device metadata. */
interface SubmissionLimits {
  maxPages: number;
  paper: "any" | "a4" | "letter";
  maxBytes: number;
  requireEmbeddedFonts: boolean;
}

export interface SubmissionProfile extends SubmissionLimits {
  /** Author-reviewed baseline. The outer limits include manuscript overrides. */
  venue?: {
    version: 1;
    name: string;
    source?: string;
    date?: string;
    profile: SubmissionLimits;
  };
}
