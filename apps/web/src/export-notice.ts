/** The export format, for the failure copy. */
export type ExportKind = "PDF" | "source bundle" | "git repository" | "PNG";

/**
 * H4 — the plain-language notice shown when an export FAILS. Every export path
 * (PDF/bundle/git/PNG) used to fail silently (no try/catch, or console.error
 * only), so a click on "Export" — or the at-risk "Back up a copy" banner, the
 * moment trust matters most — could do nothing with no explanation. Surfaced via
 * the shell-root error banner (C3 `errorNotice`); the raw error stays in the
 * console. Reassures the work is untouched. Pure — unit-tested.
 */
export function exportFailureNotice(kind: ExportKind): string {
  return `Couldn't export the ${kind}. Your work is safe and unchanged — try again, or choose another format.`;
}
