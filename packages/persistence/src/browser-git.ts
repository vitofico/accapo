/**
 * @galley/persistence/browser-git — git in the browser (ADR-0019): the
 * smart-HTTP remote sync and the export-as-git-repo core (roadmap #17.5).
 *
 * Brings in isomorphic-git, pako and the Buffer shim (over 200 kB of script), so
 * import it dynamically from the action that needs it.
 */
import "./browser-buffer.js";
export { createBrowserRemoteSync } from "./browser-remote-sync.js";
export { exportProjectAsGitRepo } from "./project-export-git.js";
