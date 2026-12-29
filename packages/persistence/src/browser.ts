/**
 * @galley/persistence/browser — the BROWSER-SAFE entry point (ADR-0019).
 *
 * Exposes the runtime-neutral pieces that need no git implementation: the
 * remote types, the redacting `pushTree`/`fetchTree` wrappers and the commit
 * message encoder. Everything that runs git itself lives in
 * `@galley/persistence/browser-git`, which the web app loads on first use.
 * The main barrel imports the Node-only `git-remote-node` and its filesystem
 * dependency. `apps/web` uses these entry points to keep Node modules out of Vite.
 */
export {
  pushTree,
  fetchTree,
  toFullRef,
  redactUrl,
  urlHasUserinfo,
  redactRemoteError,
  base64Utf8,
} from "./git-remote-shared.js";
export type { RemoteConfig, PushResult, RemoteSync, RemoteSyncError } from "./git-remote-shared.js";
// The shared commit-message encoder and trailer helpers use only strings.
export {
  encodeMessage,
  decodeMessage,
  sanitizeTrailer,
  coauthorEmail,
  CONTRIBUTOR_TRAILER,
  COAUTHOR_TRAILER,
} from "./version-message.js";
export type { VersionMessageInput } from "./version-message.js";
