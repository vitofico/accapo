/**
 * The parts of the git-remote seam that need no git implementation: its types,
 * ref-defaulting, the redacting public wrappers and the redaction itself. Kept
 * apart from `git-remote-core.ts` so the web app can validate, redact and
 * describe a remote at startup without downloading isomorphic-git.
 */
import type { VersionedFile } from "@galley/shared";

const REDACTED = "[REDACTED]";
export const DEFAULT_BRANCH = "main";

/**
 * Where/how to reach a git remote. `auth.token` is a **write-only** secret: it is
 * consumed to authenticate and is never echoed back out (see module docs).
 */
export interface RemoteConfig {
  /** Runtime-only review state for the browser smart-HTTP transport. */
  onFetchedTip?: (oid: string) => void;
  reviewedTip?: string | null;
  /** Remote URL (HTTP for the live path) or, for `LocalBareRemoteSync`, a bare-repo path. */
  url: string;
  /** Short branch name to push/fetch. Defaults to `main`. */
  ref?: string;
  /** Write-only credentials. The token never appears in any output. */
  auth?: { token: string };
}

/** Result of a push: the new projection commit and the fully-qualified ref it moved. */
export interface PushResult {
  oid: string;
  /** Fully-qualified ref, e.g. `refs/heads/main`. */
  ref: string;
}

/**
 * The semantic remote-sync seam. Implementations differ only in *transport*; the
 * projection meaning is identical. Callers go through {@link pushTree} /
 * {@link fetchTree}, which add ref-defaulting and token redaction around these.
 */
export interface RemoteSync {
  /**
   * Project `tree` as a single commit onto `fullRef` of the remote and update the
   * ref (parented onto its current tip, or a root commit if the ref is new).
   */
  pushTree(config: RemoteConfig, fullRef: string, tree: VersionedFile[]): Promise<PushResult>;
  /**
   * Read the remote's tree at `fullRef`. Returns the files (sorted by path) or
   * `null` if the ref does not exist. MUST NOT mutate anything but a private
   * scratch area; in particular it never touches caller state.
   */
  fetchTree(config: RemoteConfig, fullRef: string): Promise<VersionedFile[] | null>;
}

/** Short branch name → fully-qualified ref. `main` → `refs/heads/main`. */
export function toFullRef(ref: string | undefined): string {
  const r = ref ?? DEFAULT_BRANCH;
  return r.startsWith("refs/") ? r : `refs/heads/${r}`;
}

// --- Public entry points (ref-defaulting + redaction wrappers) ---------------

/**
 * Push the materialized `tree` (e.g. from `materializeProject`) to the configured
 * remote ref. Any failure is rethrown with the token/credentials redacted.
 */
export async function pushTree(
  sync: RemoteSync,
  config: RemoteConfig,
  tree: VersionedFile[],
): Promise<PushResult> {
  const fullRef = toFullRef(config.ref);
  try {
    return await sync.pushTree(config, fullRef, tree);
  } catch (err) {
    throw redactRemoteError(err, config);
  }
}

/**
 * Fetch the configured remote ref and return its file tree as an **import
 * candidate** — or `null` if the ref is absent. This is pure: it does NOT mutate
 * any CRDT or local store. The caller decides whether/how to apply it.
 */
export async function fetchTree(
  sync: RemoteSync,
  config: RemoteConfig,
): Promise<VersionedFile[] | null> {
  const fullRef = toFullRef(config.ref);
  try {
    return await sync.fetchTree(config, fullRef);
  } catch (err) {
    throw redactRemoteError(err, config);
  }
}

// --- Token redaction ---------------------------------------------------------

/**
 * Runtime-neutral base64 of a UTF-8 string. Uses `btoa` over a Latin-1
 * re-encoding of the UTF-8 bytes when present (browser / web worker), else a
 * small pure fallback — so the redactor never depends on Node's `Buffer`.
 */
export function base64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const g = globalThis as unknown as { btoa?: (s: string) => string };
  if (typeof g.btoa === "function") return g.btoa(binary);
  return base64FromBinary(binary);
}

/** Pure base64 over a binary (Latin-1) string — fallback when `btoa` is absent. */
function base64FromBinary(binary: string): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < binary.length; i += 3) {
    const c0 = binary.charCodeAt(i);
    const c1 = i + 1 < binary.length ? binary.charCodeAt(i + 1) : 0;
    const c2 = i + 2 < binary.length ? binary.charCodeAt(i + 2) : 0;
    out += chars[c0 >> 2];
    out += chars[((c0 & 3) << 4) | (c1 >> 4)];
    out += i + 1 < binary.length ? chars[((c1 & 15) << 2) | (c2 >> 6)] : "=";
    out += i + 2 < binary.length ? chars[c2 & 63] : "=";
  }
  return out;
}

/**
 * Strip credentials embedded as `userinfo` in a URL (`https://user:tok@host/…` →
 * `https://host/…`). Non-URLs pass through unchanged. Used so a remote URL can be
 * shown in errors/logs without leaking a baked-in token.
 */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.username || u.password) {
      u.username = "";
      u.password = "";
    }
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * True iff `url` carries `userinfo` (a `user` or `user:pass@` credential). Used to
 * fail closed BEFORE transport (ADR-0019 HIGH-1): credentials belong in the token
 * field (sent via HTTP Basic `onAuth`), never baked into the URL where they would
 * round-trip into a render path / get logged by a host. Non-URLs → `false`.
 */
export function urlHasUserinfo(url: string): boolean {
  try {
    const u = new URL(url);
    return u.username.length > 0 || u.password.length > 0;
  } catch {
    return false;
  }
}

/**
 * Decoded userinfo parts (username + password) embedded in a URL, or `[]`. The
 * `URL` API percent-DECODES `username`/`password`, so these are the cleartext
 * secrets — what we must scrub from any surfaced message (defense in depth for
 * HIGH-2, complementing the HIGH-1 fail-closed reject).
 */
function urlUserinfoSecrets(url: string): string[] {
  try {
    const u = new URL(url);
    const out: string[] = [];
    if (u.username) out.push(decodeURIComponent(u.username));
    if (u.password) out.push(decodeURIComponent(u.password));
    return out;
  } catch {
    return [];
  }
}

/** `unconfirmed`: the push was sent, but no answer says whether it was applied. */
export interface RemoteSyncError extends Error {
  unconfirmed?: boolean;
}

/**
 * Pass an error through a redactor: remove any literal `auth.token`, scrub
 * credentials embedded in the config URL, and collapse generic `user:pass@host`
 * userinfo — so a token can never ride out in a surfaced message. Returns a fresh
 * `Error` (the original may itself reference the token in nested fields).
 */
export function redactRemoteError(err: unknown, config: RemoteConfig): RemoteSyncError {
  let msg = err instanceof Error ? err.message : String(err);
  msg = scrubSecrets(msg, config);
  const out: RemoteSyncError = new Error(msg);
  out.name = err instanceof Error ? err.name : "Error";
  if ((err as RemoteSyncError | null)?.unconfirmed) out.unconfirmed = true;
  return out;
}

/** The HTTP Basic credential we send for a token (see `HttpRemoteSync.onAuth`). */
export const BASIC_PASSWORD = "x-oauth-basic";

/** base64 of `username:password`, the wire form of an HTTP Basic `Authorization` header. */
function basicBase64(username: string, password: string): string {
  return base64Utf8(`${username}:${password}`);
}

function scrubSecrets(text: string, config: RemoteConfig): string {
  let out = text;
  const token = config.auth?.token;
  if (token) {
    // 1) the literal token, 2) its URL-percent-encoded form (if it ever leaks via
    //    a URL we built), and 3) the HTTP Basic `Authorization: Basic <b64>` wire
    //    form we actually send (base64 of `token:x-oauth-basic`). All scrubbed so
    //    no on-the-wire encoding of the secret survives in a surfaced message.
    for (const form of [token, encodeURIComponent(token), basicBase64(token, BASIC_PASSWORD)]) {
      if (form) out = out.split(form).join(REDACTED);
    }
  }
  // Also scrub the token if it was embedded in the config URL's userinfo.
  out = out.split(config.url).join(redactUrl(config.url));
  // Defense in depth (HIGH-2): even though HIGH-1 fails closed on a userinfo URL,
  // scrub any DECODED url credential plus its percent-encoded and HTTP-Basic
  // base64 forms — so a cred derived from URL userinfo can never ride out, no
  // matter which encoding a transport/host echoed it as.
  const userinfo = urlUserinfoSecrets(config.url);
  for (const secret of userinfo) {
    if (!secret) continue;
    for (const form of [secret, encodeURIComponent(secret)]) {
      out = out.split(form).join(REDACTED);
    }
  }
  if (userinfo.length === 2) {
    // The Basic wire form built from `user:pass` URL creds.
    out = out.split(basicBase64(userinfo[0]!, userinfo[1]!)).join(REDACTED);
  }
  // Generic catch-all: any `scheme://user:secret@host` userinfo in the message.
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/gi, `$1${REDACTED}@`);
  return out;
}
