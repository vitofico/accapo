import { registerVersionReaders, versionIdArg, exportDocumentDefinition } from "./version-export.js";
import { CONTROL_LIMITS } from "@galley/collab";
/**
 * Control-mode tools (#16.3a, ADR-0021): `list_projects`, `list_versions`,
 * `open_project` — the kernel ASKS the browser over the control mailbox; the
 * browser is the sole authority and answers from its own stores. The read-only
 * get_version tool dispatches to either of the browser's version-file RPCs.
 * request_restore asks for a reviewable proposal only.
 *
 * #1 slice 1 adds the consent-gated READ-ONLY content tools —
 * `search_project`, `list_files`, `read_file`, each taking an explicit
 * `projectId` — which the browser answers ONLY for projects the user granted
 * file access (Settings → Agent Access, per-project, session-scoped, default
 * zero). An ungranted project comes back as a typed `consent-required`
 * refusal, which this layer surfaces as a clean "go grant it in Settings"
 * error. The kernel grants NOTHING itself: consent lives entirely in the
 * browser, and these tools are retired when `open_project` binds the session
 * (the per-project tools then own the `list_files`/`read_file` names).
 *
 * The RESPONDER IS JUST ANOTHER PEER: every response body is schema-validated
 * here (zod + custom posture checks) before anything acts on it, exactly the
 * 16.1/16.2 stance toward room peers. The high-stakes one is `open_project`:
 * its response tells the kernel which relay/room to JOIN, so it is gated by
 *   - a room-id format check (`share-` prefixed capability, bounded charset/
 *     length, and never the control room itself), and
 *   - a syncUrl posture consistent with the kernel's compile-URL rules
 *     (local-first): ws/wss, parseable, NO embedded credentials, NO
 *     query/fragment, and the host must be LOOPBACK (any port) or the EXACT
 *     relay the kernel was configured with (same scheme + host + port + path).
 *     A hostile responder can therefore never point the kernel at a foreign
 *     relay.
 * Only after all of that does the kernel join the project room with the
 * EXISTING per-project session machinery and register the per-project tools.
 *
 * ONE project per kernel session (the per-project mode's own scope): the first
 * successful `open_project` binds the session; later calls return a structured
 * `already_open` — restart the kernel to switch projects. Every RPC is
 * timeout-bounded and fail-closed (control.ts); there are no retries.
 */
import { randomBytes } from "node:crypto";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { CONTRACT_VERSION, type Capabilities, type ToolSink } from "./catalog.js";
import { projectsSpec } from "./project-tools.js";
import { z } from "zod";
import { isSafeProjectPath } from "@galley/shared";
import { PROJECT_TOOL_CAPS, TOOL_REGISTRY, escapeControlChars } from "@galley/agent";
import { sha256Hex, type ReceivedBlob, type ProposalSigner } from "@galley/collab";
import type { CompileService } from "./compile-client.js";
import { isLoopbackHost } from "./config.js";
import {
  COMPILE_PENDING_REFUSAL,
  OPEN_PROJECT_REQUIRED_REFUSAL,
  type ControlRpcOutcome,
} from "./control.js";
import { READ_LIMITS, utf8ByteLength, type ReadLimitOverrides } from "./surface.js";
import { joinRoom, type KernelSession } from "./session.js";
import type { KernelBlobSession } from "./blob-session.js";
import {
  registerProjectTools,
  jsonResult,
  errorResult,
  textResult,
  type KernelTools,
  type ProjectAttachment,
  type ToolResult,
} from "./server.js";

/**
 * Caps on what the kernel ACCEPTS from a responder (the read side of the
 * contract; the mailbox already caps raw response bytes). Entries beyond the
 * list caps are cut off with an honest `truncated` flag, never silently.
 */
export const CONTROL_TOOL_LIMITS = {
  /** Max characters of a projectId (ours are `proj-<uuid>`-scale). */
  maxProjectIdChars: 256,
  /** Max characters of a project/version display name surfaced to the client. */
  maxNameChars: 500,
  /** Max characters of a version message surfaced to the client. */
  maxMessageChars: 500,
  /** Max project entries one list_projects result carries. */
  maxProjectEntries: 200,
  /** Max version entries one list_versions result carries. */
  maxVersionEntries: 200,
  /**
   * Max diagnostics one browser-routed `compile` result carries (F9). A project
   * (or a hostile peer seeding the room) could carry thousands of diagnostics;
   * this — together with the per-message `maxToolTextChars` cap — bounds the
   * control-RPC record so a downstream model is never flooded. The browser core
   * slices to its own COMPILE_MAX_DIAGNOSTICS first; this is the kernel-side wall.
   */
  maxDiagnostics: 2000,
  /** Max hints one browser diagnostic carries, and characters of each. */
  maxHints: 4,
  maxHintChars: 512,
  /** Max characters of an open_project room id (mintShareRoom yields ~42). */
  maxRoomChars: 128,
  /** Max characters of an open_project syncUrl. */
  maxSyncUrlChars: 2048,
  /** Max characters of an open_project mainFile path (READ_LIMITS.maxPathChars). */
  maxMainFileChars: 1024,
  /** Max characters of an open_project grantId (a base64url 16-byte token is 22). */
  maxGrantIdChars: 128,
  /**
   * Max characters of a content-tool `text` body the kernel ACCEPTS from the
   * responder (#1 slice 1). The honest responder clamps to the registry's
   * PROJECT_TOOL_CAPS.resultMaxChars (28k); this sits comfortably above it so
   * honest answers always pass, while a hostile peer racing the correlation
   * cannot flood the MCP client through this channel.
   */
  maxToolTextChars: 60_000,
  /** Max characters of a content-tool `summary` line. */
  maxToolSummaryChars: 500,
} as const;

/**
 * A1 export channel caps. The kernel reserves inbound capacity for the PDF up
 * front, so it picks a sane PDF ceiling (32 MiB) within the blob channel's
 * BLOB_MAX_TRANSFER_BYTES (64 MiB), and a 30s deadline for the whole handshake
 * (compile + push). On any failure → fail closed + release the reservation.
 */
export const EXPORT_COMPILED_MAX_BYTES = 32 * 1024 * 1024;
export const EXPORT_COMPILED_TIMEOUT_MS = 30_000;
/** The only artifact media type A1 produces. */
const EXPORT_COMPILED_MIME = "application/pdf";

/** A lowercase 64-hex sha256 — the descriptor's integrity anchor. */
const HEX64_RE = /^[0-9a-f]{64}$/;

/**
 * The validated `export_compiled` control response (A1): the browser responder
 * answers `{transferId, hash, size, mime}`, HMAC-signed with the per-grant
 * responseKey (the kernel verifies the signature in the rpc layer). The kernel
 * accepts the pushed blob ONLY when its {hash,size} match THIS signed descriptor —
 * so a 3rd room peer cannot forge a descriptor the kernel matches bytes against.
 * Bounded + extra fields dropped, like every other responder payload.
 */
const exportCompiledResultSchema = z
  .object({
    transferId: z.string().min(1).max(64),
    hash: z.string().regex(HEX64_RE),
    size: z.number().int().nonnegative().max(EXPORT_COMPILED_MAX_BYTES),
    // The ONLY artifact media type A1 accepts — validated on the descriptor (rd-A1
    // §6); the received blob's mime is checked against it too.
    mime: z.literal(EXPORT_COMPILED_MIME),
  })
  .passthrough();

/**
 * A project room id must look like what the browser's Share/open flow MINTS:
 * the `share-` prefix plus >=16 chars of CSPRNG body (uuid/hex charset). The
 * stable project id is NEVER itself a room capability (ADR-0021), so anything
 * else — including the control room id — is refused before any join.
 */
const PROJECT_ROOM_RE = /^share-[A-Za-z0-9-]{16,}$/;

/**
 * The per-grant token's accepted shape (ADR-0023 §1): a non-empty, bounded
 * base64url token (`[A-Za-z0-9_-]`). It is bound into the proposal signing scope
 * AND the HKDF key, so a value outside this charset would derive a mismatched
 * key — the kernel re-checks it (the browser responder validated it too) before
 * binding it to the joined session.
 */
const GRANT_ID_RE = /^[A-Za-z0-9_-]+$/;

/** Why an open_project grantId is unacceptable, or null when it passes (ADR-0023 §1). */
export function projectGrantViolation(grantId: string): string | null {
  if (grantId.length === 0) return "grantId must be a non-empty string";
  if (grantId.length > CONTROL_TOOL_LIMITS.maxGrantIdChars) {
    return `grantId exceeds ${CONTROL_TOOL_LIMITS.maxGrantIdChars} characters`;
  }
  if (!GRANT_ID_RE.test(grantId)) {
    return "grantId is not a base64url token (charset [A-Za-z0-9_-])";
  }
  return null;
}

/** Why an open_project room id is unacceptable, or null when it passes. */
export function projectRoomViolation(room: string, controlRoom: string): string | null {
  if (room.length > CONTROL_TOOL_LIMITS.maxRoomChars) {
    return `room id exceeds ${CONTROL_TOOL_LIMITS.maxRoomChars} characters`;
  }
  if (!PROJECT_ROOM_RE.test(room)) {
    return "room id is not a freshly minted share room (expected share-<random> — " +
      "the browser must mint a project room, never reuse another identifier)";
  }
  if (room === controlRoom) {
    return "room id is the control room itself — a project room must be a fresh share room";
  }
  return null;
}

/**
 * Why an open_project syncUrl is unacceptable, or null when it passes. The
 * accepted set, documented (local-first, mirroring the compile-URL posture):
 *   - scheme ws:// or wss://, parseable, no embedded credentials, no query or
 *     fragment (the session appends `/<room>` — extra URL parts would smuggle
 *     state into the join), AND
 *   - a LOOPBACK host (localhost / 127.0.0.0/8 / ::1; any port), OR exactly
 *     the relay this kernel was configured with (same scheme, host, port, and
 *     path) — the project room lives on the same relay as the control room in
 *     every supported deployment, so anything else is treated as a redirect
 *     attempt and refused.
 */
export function projectSyncUrlViolation(raw: string, configuredSyncUrl: string): string | null {
  if (raw.length > CONTROL_TOOL_LIMITS.maxSyncUrlChars) {
    return `syncUrl exceeds ${CONTROL_TOOL_LIMITS.maxSyncUrlChars} characters`;
  }
  if (!/^wss?:\/\//.test(raw)) return "syncUrl must be a ws:// or wss:// URL";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "syncUrl is not a valid URL";
  }
  if (url.username !== "" || url.password !== "") {
    return "syncUrl must not contain credentials";
  }
  if (url.search !== "" || url.hash !== "") {
    return "syncUrl must not contain a query or fragment";
  }
  if (isLoopbackHost(url.hostname)) return null;
  let configured: URL;
  try {
    configured = new URL(configuredSyncUrl);
  } catch {
    return "the kernel's configured sync URL is not parseable"; // unreachable: config validated it
  }
  const trim = (p: string): string => p.replace(/\/+$/, "");
  const sameRelay =
    url.protocol === configured.protocol &&
    url.hostname === configured.hostname &&
    url.port === configured.port &&
    trim(url.pathname) === trim(configured.pathname);
  if (!sameRelay) {
    // Described, never quoted (Security round 3): the OFFERED url is hostile
    // peer text, and the CONFIGURED relay url is deployment detail — neither
    // belongs in a client-visible payload.
    return (
      "the offered sync URL is neither loopback nor this kernel's configured relay " +
      "(scheme, host, port, and path must all match) — refusing to join a foreign relay"
    );
  }
  return null;
}

/** One validated project row surfaced by list_projects. */
const projectEntrySchema = z
  .object({
    projectId: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxProjectIdChars),
    name: z.string().max(CONTROL_TOOL_LIMITS.maxNameChars),
    lastModified: z.number().finite().optional(),
  })
  // Tolerate (and DROP) extra fields a newer responder may add — the kernel
  // re-emits only the validated picks, never a passthrough of peer data.
  .passthrough();

/** Old browsers return only an array, even when they have silently cut it
 * to 200 rows. A full legacy page cannot prove completeness. */
function parsePage<T extends z.ZodType>(
  value: unknown, entry: T, offset: number, limit: number, allowLegacy = false,
) {
  if (allowLegacy && Array.isArray(value) && offset === 0) {
    const rows = z.array(entry).safeParse(value);
    if (!rows.success) return null;
    const truncated = rows.data.length >= limit;
    return {
      items: rows.data.slice(0, limit),
      info: {
        truncated,
        ...(truncated ? { note: "This browser may have truncated the list. Update Accapo for pagination." } : {}),
      },
    };
  }
  const parsed = z.object({
    items: z.array(entry).max(limit),
    nextOffset: z.number().int().positive().max(999_999_999).optional(),
  }).safeParse(value);
  if (!parsed.success) return null;
  const { items, nextOffset } = parsed.data;
  if (nextOffset !== undefined && (!items.length || nextOffset !== offset + items.length)) return null;
  return { items, info: {
    truncated: nextOffset !== undefined,
    ...(nextOffset !== undefined ? { nextCursor: String(nextOffset) } : {}),
  } };
}

/**
 * The validated `create_project` control response (F1): the browser (the
 * project-library authority) minted a brand-new registry-only project and
 * returned its `{projectId, name}`. Bounded on the read side like every other
 * responder payload; extra fields tolerated and DROPPED.
 */
const createProjectResultSchema = z
  .object({
    projectId: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxProjectIdChars),
    name: z.string().max(CONTROL_TOOL_LIMITS.maxNameChars),
  })
  .passthrough();

/** One validated version-metadata row surfaced by list_versions (NO file contents). */
const versionEntrySchema = z
  .object({
    id: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxProjectIdChars),
    name: z.string().max(CONTROL_TOOL_LIMITS.maxNameChars),
    message: z.string().max(CONTROL_TOOL_LIMITS.maxMessageChars).optional(),
    createdAt: z.number().finite().optional(),
  })
  .passthrough();


/** The open_project handoff payload (shape only — posture checks follow). */
const openProjectSchema = z
  .object({
    syncUrl: z.string().max(CONTROL_TOOL_LIMITS.maxSyncUrlChars),
    room: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxRoomChars),
    projectId: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxProjectIdChars),
    mainFile: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxMainFileChars),
    grantId: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxGrantIdChars),
  })
  .passthrough();

/**
 * A validated content-tool result (#1 slice 1): the browser-side registry
 * adapter answers `{ text, summary }`. Bounded on the read side like every
 * other responder payload; extra fields are tolerated and DROPPED.
 */
const toolResultSchema = z
  .object({
    text: z.string().max(CONTROL_TOOL_LIMITS.maxToolTextChars),
    summary: z.string().max(CONTROL_TOOL_LIMITS.maxToolSummaryChars).optional(),
  })
  .passthrough();

/**
 * A validated list_version_files result (B4): the browser answers `{files, truncated}`
 * where each file is `{path, size}` — METADATA ONLY, never the text. Bounded on the
 * read side like every other responder payload; extra fields tolerated and DROPPED.
 */
const versionFileEntrySchema = z
  .object({
    path: z.string().max(CONTROL_TOOL_LIMITS.maxMainFileChars),
    size: z.number().finite().nonnegative(),
  })
  .passthrough();

const versionFilesResultSchema = z
  .object({
    files: z.array(versionFileEntrySchema).max(CONTROL_TOOL_LIMITS.maxVersionEntries),
    truncated: z.boolean().optional(),
  })
  .passthrough();

/**
 * A validated read_version_file result (B4): the browser answers `{text}` — one
 * file's contents at a named version. Bounded by the same `maxToolTextChars` cap
 * as every other content-tool text body (the honest responder clamps far below it).
 */
const versionFileTextSchema = z
  .object({
    text: z.string().max(CONTROL_TOOL_LIMITS.maxToolTextChars),
  })
  .passthrough();

/**
 * A validated `request_restore_version` result (B3): the browser computed the
 * restore diff and returned a STRUCTURED domain outcome. The kernel NEVER writes
 * files — it only relays this. The DOMAIN outcomes ride on `ok:true` (C2) so they
 * survive the rpc layer's refusal-flattening (a non-consent `ok:false` is
 * collapsed to one generic line, losing the reason); the agent can therefore tell
 * a `not_open` from a `too_large` from a real `restore_proposed`. The status is a
 * CLOSED enum so a hostile/buggy peer cannot smuggle an "applied" claim through
 * this channel; `proposalId` rides only with `restore_proposed`. Extra fields
 * tolerated and DROPPED.
 */
const restoreVersionResultSchema = z
  .object({
    status: z.enum([
      "restore_proposed",
      "no_changes",
      "not_open",
      "unknown_version",
      "too_large",
      "conflict",
    ]),
    proposalId: z.string().min(1).max(CONTROL_TOOL_LIMITS.maxProjectIdChars).optional(),
  })
  .passthrough();

/**
 * The responder's machine-readable consent marker (#1 slice 1): a refusal whose
 * error starts with this means "the human has not granted file access for that
 * project yet" — the kernel maps it to a clean tell-the-user-where-to-click
 * message instead of relaying the raw refusal envelope.
 */
const CONSENT_REQUIRED_MARKER = "consent-required";

/** The clean MCP error for a consent-required refusal. Static, helpful, honest.
 * The projectId is the CLIENT's own argument (bounded by the input schema), and
 * it is JSON-escaped anyway so a control character can never break the line. */
function consentRequiredError(tool: string, projectId: string): string {
  return (
    `${tool}: the browser has not granted file access for project ${JSON.stringify(projectId)} ` +
    "in this session — in Galley, open Settings → Agent Access and click " +
    '"Allow file access (this session)" for that project, then retry'
  );
}

/** The registry's own description for a tool name (the specs are workspace-shared). */
function registryDescription(name: string): string {
  return TOOL_REGISTRY.find((e) => e.spec.name === name)?.spec.description ?? "";
}

export interface ControlToolDeps {
  /** The bounded control-room RPC (control.ts). */
  rpc(op: string, params: Record<string, unknown>, timeoutMs?: number): Promise<ControlRpcOutcome>;
  /** Whether the control room's relay link is open, for get_capabilities. */
  relayConnected?: () => boolean;
  /** The kernel's OWN configured relay — the origin anchor for the syncUrl posture. */
  configuredSyncUrl: string;
  /** The control room id (an open_project response must never name it as the project room). */
  controlRoom: string;
  /**
   * The per-session pairing secret (ADR-0021 HIGH-1). The kernel already holds it
   * to VERIFY control responses; ADR-0023 §1 also uses it to derive the per-grant
   * key that SIGNS proposals, so it is threaded into the project-room join.
   */
  responseKey: Uint8Array;
  /** CLI-owned ordering store, retained across fresh kernel processes. */
  reserveProposalSequence?: ProposalSigner["reserveSequence"];
  /** The compile seam for the per-project tools registered after open_project. */
  compileService?: CompileService;
  readLimits?: ReadLimitOverrides;
  /** Injectable project-room join for tests; defaults to the REAL session machinery. */
  joinProject?: (config: {
    readLimits?: ReadLimitOverrides;
    syncUrl: string;
    room: string;
    filePath: string;
    grantId: string;
    controlRoom: string;
    projectId: string;
    responseKey: Uint8Array;
    reserveProposalSequence?: ProposalSigner["reserveSequence"];
  }) => KernelSession;
  /** How long open_project waits for the project file to replicate after the join. */
  projectReadyTimeoutMs?: number;
  /**
   * How long the open_project RPC waits for the browser to ANSWER (#16.3).
   * Default 120_000ms — far longer than the default control RPC timeout
   * (CONTROL_RPC_TIMEOUT_MS, 10s) because a human must approve the per-request
   * consent modal in the browser first. The browser auto-denies at 90s, so the
   * kernel (waiting 120s) always gets a definite answer before its own deadline.
   * list_projects / list_versions keep the default. Injectable for tests.
   */
  openProjectRpcTimeoutMs?: number;
}

/** Default open_project RPC wait (#16.3) — accommodates human consent in the browser. */
export const OPEN_PROJECT_RPC_TIMEOUT_MS = 120_000;

/** Mint a fresh, unguessable transferId (A1) — 16 CSPRNG bytes as 32 lowercase hex. */
function mintExportTransferId(): string {
  return randomBytes(16).toString("hex");
}

/** The `project` every project-scoped tool takes, as on the hosted connector (ADR-0033 §5). */
const projectArg = z
  .string()
  .min(1)
  .max(CONTROL_TOOL_LIMITS.maxProjectIdChars)
  .describe("The projectId of the project, as returned by list_projects.");

/** Deps for {@link registerExportDocumentTool} (A1) — the control RPC + the joined session. */
export interface ExportDocumentToolDeps {
  /** Injected only in tests: fills the new, exclusively created PDF. */
  writeFile?: (file: FileHandle, data: Uint8Array) => Promise<void>;
  rpc(op: string, params: Record<string, unknown>, timeoutMs?: number): Promise<ControlRpcOutcome>;
  /**
   * The blob channel of the room this session joined for `project` (opt-in —
   * connected on first use), or the result to answer with when there is none.
   * Read per call: the tool is registered before any project is open.
   */
  blob(project: string): KernelBlobSession | { refusal: ToolResult };
  /** Injectable caps/timeout for tests; default to the module constants. */
  maxBytes?: number;
  timeoutMs?: number;
  /** Injectable transferId minter for tests; default CSPRNG. */
  mintTransferId?: () => string;
}

/** Deps for {@link buildBinaryUploader} (A2) — the control RPC + the joined session blob channel. */
export interface BinaryUploaderDeps {
  rpc(op: string, params: Record<string, unknown>, timeoutMs?: number): Promise<ControlRpcOutcome>;
  /** The blob channel of the joined project room (opt-in — connected on first use). */
  blob: KernelBlobSession;
  /** The bound project id (echoed in the expect_blob RPC; the responder must answer for it). */
  projectId: string;
}

/** The expect_blob RPC result shape the browser returns (A2): whether it reserved capacity. */
const expectBlobResultSchema = z.object({
  reserved: z.boolean(),
  protocol: z.literal("galley-blob-v1").optional(),
});

/**
 * Build the binary-upload seam (A2) the per-project `propose_changes` tool calls per
 * create-binary op. The kernel is the SENDER. Per blob:
 *   1. hash = sha256(bytes), size = bytes.length;
 *   2. ensure the blob channel is connected, then ASK the browser to RESERVE
 *      inbound capacity via the `expect_blob {projectId, hash, size}` control RPC
 *      (the descriptor + the bytes race on different sockets, so the reservation
 *      must exist before the push). A non-ok RPC → `browser_unavailable`; a
 *      `{reserved:false}` → `blob_quota_exceeded` (no channel / not authenticated /
 *      buffer full); publish NOTHING.
 *   3. `putBlob(bytes, mime)` — push the bytes; resolves ONLY on the browser's
 *      MAC-verified COMPLETE. A reject → `push_failed`; publish NOTHING.
 * Returns the content-addressed `{hash,size,mime}` pointer on success. Fail-closed
 * + structured: the propose_changes handler turns a failure into a no-publish result.
 */
export function buildBinaryUploader(deps: BinaryUploaderDeps): NonNullable<KernelTools["uploadBinary"]> {
  return async (bytes, mime) => {
    const size = bytes.length;
    if (size > BLOB_UPLOAD_MAX_BYTES) {
      return {
        ok: false,
        reason: "blob_too_large",
        message: `the file is ${size} bytes — the limit is ${BLOB_UPLOAD_MAX_BYTES}`,
      };
    }
    let hash: string;
    try {
      hash = await sha256Hex(bytes);
    } catch {
      return { ok: false, reason: "push_failed", message: "the bytes could not be hashed" };
    }
    deps.blob.connect(); // opt-in; idempotent
    // RESERVE on the browser BEFORE pushing — the bytes may arrive before the
    // browser would otherwise expect them, and an unexpected inbound transfer is
    // rejected. Anything but `reserved:true` → fail closed, push nothing.
    const outcome = await deps.rpc("expect_blob", { projectId: deps.projectId, hash, size });
    // Nobody answered, or the request was refused: a smaller file would not help.
    if (!outcome.ok) return { ok: false, reason: "browser_unavailable", message: outcome.error };
    const parsed = expectBlobResultSchema.safeParse(outcome.result);
    const compatible = parsed.success && parsed.data.protocol === "galley-blob-v1";
    if (!parsed.success || !parsed.data.reserved) {
      return {
        ok: false,
        reason: "blob_quota_exceeded",
        message: "the browser could not reserve capacity for the upload (channel unavailable or buffer full)",
      };
    }
    const release = async () => {
      try {
        await deps.rpc("release_blob", { projectId: deps.projectId, hashes: [{ hash, size }] });
      } catch { /* best-effort cleanup; report the original transfer failure */ }
    };
    if (!compatible) {
      await release();
      return {
        ok: false,
        reason: "binary_protocol_unsupported",
        message: "the Galley web app must be updated and reloaded before this kernel can upload binary files",
      };
    }
    // PUSH the bytes; `putBlob` resolves ONLY on the browser's verified COMPLETE.
    try {
      const result = await deps.blob.putBlob(bytes, mime);
      return { ok: true, hash: result.hash, size: result.size, mime };
    } catch {
      await release();
      return {
        ok: false,
        reason: "push_failed",
        message: "the blob transfer did not receive authenticated completion from the browser; check the sync relay's galley-blob-v1 routing and reload Galley",
      };
    }
  };
}

/** The hard ceiling on ONE binary upload (A2). Mirrors the mailbox blob cap (64 MiB). */
export const BLOB_UPLOAD_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Build the binary-RELEASE seam (A2/C1b) the propose_changes tool calls when an
 * upload fails partway, or publish throws after bytes were uploaded. It sends a
 * best-effort `release_blob {projectId, hashes:[{hash,size}]}` control RPC so the
 * browser drops the earlier reservations (and their lease timers). Never throws;
 * a failed release is swallowed (the browser's lease will still auto-release).
 */
export function buildBinaryReleaser(deps: {
  rpc(op: string, params: Record<string, unknown>, timeoutMs?: number): Promise<ControlRpcOutcome>;
  projectId: string;
}): NonNullable<KernelTools["releaseBinary"]> {
  return async (hashes) => {
    if (hashes.length === 0) return;
    try {
      await deps.rpc("release_blob", { projectId: deps.projectId, hashes });
    } catch {
      // best-effort: the browser's expect_blob lease auto-releases regardless.
    }
  };
}

const sourcePositionSchema = z.object({
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

/**
 * The validated browser-routed `compile` result (F9). The browser answers
 * `{ok, pageCount, diagnostics}` — the diagnostics it already computed for its
 * live preview. Bound the array length AND each diagnostic's message/path so a
 * project (or a hostile peer seeding the room) cannot overflow the control-RPC
 * record cap or flood a downstream model; drop any extra fields the responder
 * sends (`.passthrough()` tolerates them but we re-emit only the validated picks).
 * `span` and `hints` are extras: an older browser omits them, and a malformed one
 * is dropped rather than costing the agent the diagnostic it belongs to.
 */
const compileBrowserResultSchema = z
  .object({
    scratchDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    ok: z.boolean(),
    pageCount: z.number().int().nonnegative().nullable(),
    diagnostics: z
      .array(
        z
          .object({
            severity: z.enum(["error", "warning"]),
            message: z.string().max(CONTROL_TOOL_LIMITS.maxToolTextChars),
            path: z.string().max(CONTROL_TOOL_LIMITS.maxMainFileChars).optional(),
            span: z
              .object({
                offset: z.number().int().nonnegative(),
                endOffset: z.number().int().nonnegative(),
                start: sourcePositionSchema,
                end: sourcePositionSchema,
              })
              .optional()
              .catch(undefined),
            hints: z.array(z.string()).optional().catch(undefined),
          })
          .passthrough(),
      ),
  })
  .passthrough();

/**
 * Build the browser-routed compile seam (F9/F5) the per-project `compile` tool
 * uses when NO loopback `--compile-url` is configured. It asks the paired browser
 * — which already compiles its live preview — to relay the diagnostics it computed
 * via the `compile {projectId}` control RPC. DIAGNOSTICS ONLY: no document leaves
 * the browser, no PDF bytes ride along (that is export_compiled's blob-channel job).
 * Fail-closed + structured:
 *   - a non-ok RPC (refusal / timeout) → `{error}` with the kernel-local text
 *     (control.ts already flattens a peer refusal into `outcome.error`);
 *   - a result that does not parse → `{error: "the browser returned an invalid
 *     compile result"}` (never the raw payload);
 *   - on success re-emit ONLY the validated picks, escaping control chars on the
 *     author-controlled message/path/hints (same policy as list_files/list_versions).
 * The kernel's `compile` handler maps `{error}` → an isError result and a parsed
 * `{ok,pageCount,diagnostics}` → its `source:"browser"` payload.
 */
/** How often, and how far apart, a "still compiling" answer is re-asked (~6s in all). */
const COMPILE_PENDING_ATTEMPTS = 8;
const COMPILE_PENDING_RETRY_MS = 750;

export function buildBrowserCompiler(deps: {
  rpc(op: string, params: Record<string, unknown>, timeoutMs?: number): Promise<ControlRpcOutcome>;
  projectId: string;
  /** Pause between "still compiling" retries; a test seam. */
  pendingRetryMs?: number;
}): NonNullable<KernelTools["compileBrowser"]> {
  return async (scratch) => {
    const params = {projectId:deps.projectId, ...(scratch && {scratch})};
    if (scratch && Buffer.byteLength(JSON.stringify({op:"compile",params})) > CONTROL_LIMITS.maxRequestBytes)
      return {code:"too_large", error:"Browser preview exceeds the 16 KiB control limit. Use a smaller draft or a configured compiler."};
    // The browser reports the build its preview ALREADY made and triggers none, so
    // right after an accepted change it answers "still compiling". Wait that out
    // here rather than hand every agent a retry loop; a preview that never
    // settles still surfaces the honest compile-pending line.
    let outcome = scratch ? await deps.rpc("compile",params,30_000) : await deps.rpc("compile",params);
    for (
      let attempt = 1;
      !scratch && !outcome.ok && outcome.error === COMPILE_PENDING_REFUSAL && attempt < COMPILE_PENDING_ATTEMPTS;
      attempt++
    ) {
      await new Promise((resolve) => setTimeout(resolve, deps.pendingRetryMs ?? COMPILE_PENDING_RETRY_MS));
      outcome = await deps.rpc("compile", { projectId: deps.projectId });
    }
    if (!outcome.ok) return { error: outcome.error, ...(outcome.code !== undefined && { code: outcome.code }) };
    const parsed = compileBrowserResultSchema.safeParse(outcome.result);
    if (!parsed.success) return { error: "the browser returned an invalid compile result" };
    return {
      ...(scratch && parsed.data.scratchDigest && {scratchDigest:parsed.data.scratchDigest}),
      ok: parsed.data.ok,
      pageCount: parsed.data.pageCount,
      // Bound the relayed set: a project (or hostile peer) may seed more than the
      // cap — slice rather than reject so a valid compile result with many
      // diagnostics still reaches the agent (F9/F5).
      diagnostics: parsed.data.diagnostics.slice(0, CONTROL_TOOL_LIMITS.maxDiagnostics).map((d) => ({
        severity: d.severity,
        message: escapeControlChars(d.message),
        ...(d.path !== undefined ? { path: escapeControlChars(d.path) } : {}),
        ...(d.span !== undefined ? { span: d.span } : {}),
        ...(d.hints !== undefined
          ? {
              hints: d.hints
                .slice(0, CONTROL_TOOL_LIMITS.maxHints)
                .map((hint) => escapeControlChars(hint.slice(0, CONTROL_TOOL_LIMITS.maxHintChars))),
            }
          : {}),
      })),
    };
  };
}

/**
 * Register the `export_document` tool (A1) for a joined session. The handshake:
 *   1. MINT a fresh transferId, ensure the kernel blob channel is connected, and
 *      RESERVE inbound capacity (`expectTransfer`) BEFORE sending the RPC — the
 *      descriptor + bytes race on different sockets, so the reservation must exist
 *      before the browser pushes.
 *   2. Send the control RPC `export_compiled {projectId, transferId, maxBytes}`.
 *   3. The browser compiles, pushes the PDF over the blob channel under the SAME
 *      transferId, and returns the SIGNED `{transferId, hash, size, mime}`.
 *   4. The kernel awaits BOTH the verified signed response (the rpc layer checks
 *      the HMAC) AND the matching received blob, and SUCCEEDS only when the blob's
 *      {hash,size} EQUAL the signed descriptor's. THE SECURITY CRUX: a 3rd room
 *      peer can push bytes but cannot forge the signed descriptor, and the kernel
 *      accepts only a blob matching that descriptor.
 *   5. On RPC failure / id or {hash,size} mismatch / timeout → FAIL CLOSED and
 *      release the reservation (`unexpectTransfer`).
 * The artifact stays in the kernel blob buffer accessible by hash; the tool
 * returns `{status:"exported", hash, size, mime}` (no inline bytes — A1 exposes
 * the metadata + a takeable handle).
 */
export function registerExportDocumentTool(server: ToolSink, deps: ExportDocumentToolDeps): void {
  const maxBytes = deps.maxBytes ?? EXPORT_COMPILED_MAX_BYTES;
  const timeoutMs = deps.timeoutMs ?? EXPORT_COMPILED_TIMEOUT_MS;
  const mint = deps.mintTransferId ?? mintExportTransferId;

  server.registerTool(
    "export_document",
    exportDocumentDefinition.paired,
    async ({ project, delivery = "artifact", hash, destPath }) => {
      const blob = deps.blob(project);
      if ("refusal" in blob) return blob.refusal;
      if (delivery === "save") {
        if (!hash || !destPath || !/\.pdf$/i.test(destPath))
          return errorResult("export_document: saving requires the returned hash and a new .pdf destPath.");
        return saveHeldPdf(blob, hash, destPath, deps.writeFile);
      }
      if (delivery !== "artifact" || hash !== undefined || destPath !== undefined)
        return errorResult("export_document: use delivery='save' with hash and destPath.");
      // MINT + RESERVE before the RPC (the bytes may arrive before the response).
      const transferId = mint();
      blob.connect(); // opt-in; idempotent
      if (!blob.expectTransfer(transferId, maxBytes)) {
        return errorResult(
          "export_document: could not reserve buffer capacity for the export (the kernel blob " +
            "buffer is full) — try again shortly",
        );
      }
      // CENTRALIZED failure cleanup (rd-A1 §4): on EVERY non-success exit, DRAIN any
      // delivered-but-unpromoted candidate AND withdraw the reservation (which also
      // aborts a bound in-flight transfer), so a delivered blob is never orphaned and
      // the quota is freed exactly once. `unexpectTransfer` itself drops the buffered
      // candidate, so this is leak-free.
      const fail = (message: string, code?: string): ReturnType<typeof errorResult> => {
        blob.unexpectTransfer(transferId);
        return errorResult(message, code);
      };
      // ONE absolute deadline for the WHOLE handshake (rd-A1 §6): the RPC wait AND
      // the blob wait share it, so the export honors the single documented budget
      // instead of stacking two full timeouts.
      const deadline = Date.now() + timeoutMs;
      try {
        const outcome = await deps.rpc(
          "export_compiled",
          { projectId: project, transferId, maxBytes },
          timeoutMs,
        );
        if (!outcome.ok) return fail(`export_document: ${outcome.error}`, outcome.code);
        const parsed = exportCompiledResultSchema.safeParse(outcome.result);
        if (!parsed.success) {
          return fail(
            "export_document: the responder returned an invalid response (expected " +
              "{transferId, hash, size, mime:'application/pdf'})",
          );
        }
        const descriptor = parsed.data;
        // The responder must answer for the id WE minted — a swapped id is refused
        // (it would correlate the bytes with a different reservation).
        if (descriptor.transferId !== transferId) {
          return fail(
            "export_document: the responder answered for a different transfer — refusing the export",
          );
        }
        // THE SECURITY CRUX + the candidate/promote LOOP (rd-A1 §2). Now the SIGNED
        // descriptor {hash,size,mime} is known, wait for a CANDIDATE that MATCHES it,
        // within the REMAINING budget of the SINGLE absolute deadline. A 3rd peer's
        // forged early candidate (wrong hash/size/mime) is DISCARDED and the wait
        // continues with the reservation STILL LIVE — so the real browser's transfer
        // still promotes. Only a matching candidate succeeds; a deadline with no match
        // fails closed. The reservation is withdrawn exactly once (on promotion via
        // the success path's unexpectTransfer, or on timeout/error via fail()).
        const remaining = Math.max(0, deadline - Date.now());
        const matches = (b: ReceivedBlob): boolean =>
          b.hash === descriptor.hash && b.size === descriptor.size && b.mime === descriptor.mime;
        const received = await blob.awaitMatchingCandidate(transferId, matches, remaining);
        if (received === undefined) {
          return fail(
            "export_document: a compiled PDF matching the signed descriptor was not received " +
              "within the deadline — the export did not complete",
          );
        }
        // Promote the exact verified transfer. Release its reserved quota
        // synchronously before charging the retained copy to avoid double counting.
        const artifact = blob.takeBlobByTransfer(transferId);
        blob.unexpectTransfer(transferId);
        if (!artifact || !matches(artifact) || !blob.retainBlob(artifact))
          return errorResult("export_document: the verified PDF could not be retained. Export again.");
        return jsonResult({
          status: "exported",
          hash: received.hash,
          size: received.size,
          mime: descriptor.mime,
          note: "Use export_document with the same project, delivery='save', hash and an absolute, new .pdf destPath.",
        });
      } catch (err) {
        return fail(`export_document: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );
}

const SAVE_FAILURES: Record<string, string> = {
  EEXIST: "a file already exists at destPath and is never overwritten",
  ENOENT: "the folder of destPath does not exist",
  EACCES: "there is no permission to write at destPath",
  EPERM: "there is no permission to write at destPath",
  ENOSPC: "the disk is full",
};

/** Create `path` exclusively. A write that fails midway leaves no partial file. */
async function writeNewFile(
  path: string,
  bytes: Uint8Array,
  write: NonNullable<ExportDocumentToolDeps["writeFile"]>,
) {
  const file = await open(path, "wx", 0o600);
  try {
    try {
      await write(file, bytes);
    } finally {
      await file.close();
    }
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  }
}

/** Consume the pin once. A failed exclusive create can be retried at a new path. */
async function saveHeldPdf(
  blob: KernelBlobSession,
  hash: string,
  destPath: string,
  write: NonNullable<ExportDocumentToolDeps["writeFile"]> = (file, bytes) => file.writeFile(bytes),
) {
  if (!isAbsolute(destPath))
    return errorResult("export_document: destPath must be an absolute path (no ~ and no relative path).");
  const artifact = blob.takeBlob(hash);
  if (!artifact)
    return errorResult("export_document: no held artifact with that hash. Run export_document with delivery='artifact' first.");
  try {
    await writeNewFile(destPath, artifact.bytes, write);
    return jsonResult({ status: "saved", path: destPath, size: artifact.size });
  } catch (error) {
    const reason = SAVE_FAILURES[(error as NodeJS.ErrnoException)?.code ?? ""];
    const held = blob.retainBlob(artifact);
    return errorResult("export_document: could not write a new PDF" + (reason ? `: ${reason}. ` : ". ") +
      (held ? "Retry with a new writable .pdf path." : "Export again before retrying."));
  }
}

export function pairedCapabilities(deps:ControlToolDeps) {
  const readLimits = {
    maxFileBytes: deps.readLimits?.maxFileBytes ?? READ_LIMITS.maxFileBytes,
    maxListEntries: deps.readLimits?.maxListEntries ?? READ_LIMITS.maxListEntries,
    defaultContextChars: deps.readLimits?.defaultContextChars ?? READ_LIMITS.defaultContextChars,
  };

  return {
    mode:"paired",compile:deps.compileService?"loopback":"browser",binaryUpload:"requires_channel",
    historySourcesConfigured:["browser"],pdfExport:"requires_channel",imports:"manual_review",readLimits,
  } satisfies Capabilities;
}

/** Registers the tools and returns the connection's health, read on demand. It names no room. */
export function registerControlTools(server: ToolSink, deps: ControlToolDeps, capabilities=pairedCapabilities(deps)): () => object {
  const joinProject=deps.joinProject??joinRoom;
  const {readLimits}=capabilities;

  /** The one project this session is bound to, once open_project succeeded. */
  let bound:
    | {
        projectId: string;
        room: string;
        session: KernelSession;
        attachment: ProjectAttachment;
      }
    | undefined;
  /** Guards CONCURRENT open_project calls — only one join may be in flight. */
  let opening = false;

  /** Run one consent-gated content tool over the control mailbox (#1 slice 1). */
  const runContentTool = async (
    tool: string,
    projectId: string,
    params: Record<string, unknown>,
  ): Promise<ReturnType<typeof jsonResult>> => {
    const offset = Number(params["offset"] ?? 0);
    const outcome = await deps.rpc(tool, {
      projectId, ...params,
      ...(tool === "list_files" ? { offset, limit: readLimits.maxListEntries } : {}),
      ...(tool === "read_file" ? { maxFileBytes: readLimits.maxFileBytes } : {}),
    });
    if (!outcome.ok) {
      // The typed consent refusal → a clean "go grant it" message. Since
      // MEDIUM-3, `outcome.error` is ALWAYS kernel-local text (the rpc layer
      // classifies even VERIFIED, HMAC-authenticated responder refusals into
      // local strings), so nothing relayed here ever originated on the wire.
      if (outcome.error.includes(CONSENT_REQUIRED_MARKER)) {
        return errorResult(consentRequiredError(tool, projectId), "consent_required");
      }
      return errorResult(`${tool}: ${outcome.error}`, outcome.code);
    }
    if (tool === "list_files") {
      const page = parsePage(outcome.result, z.object({
        path: z.string().min(1).max(READ_LIMITS.maxPathChars),
      }), offset, readLimits.maxListEntries);
      if (page) return jsonResult({ files: page.items, ...page.info });
      // Legacy text cannot be paged or reliably counted.
      if (offset > 0 || deps.readLimits?.maxListEntries !== undefined)
        return errorResult("list_files: this browser cannot supply a bounded page. Update Accapo.");
    }
    if (tool === "read_file") {
      const raw = z.object({ rawText: z.string() }).safeParse(outcome.result);
      const status = z.object({ status: z.enum(["file_too_large", "file_not_found"]) }).safeParse(outcome.result);
      if (status.success && status.data.status === "file_not_found")
        return errorResult("read_file: no file at this path");
      if (status.success || (raw.success && (raw.data.rawText.length > PROJECT_TOOL_CAPS.readFileMaxChars ||
          utf8ByteLength(raw.data.rawText) > readLimits.maxFileBytes)))
        return errorResult("read_file: file exceeds the configured byte limit or browser character cap. Open the project for larger reads.");
      if (raw.success) return textResult(raw.data.rawText);
    }
    const parsed = toolResultSchema.safeParse(outcome.result);
    if (!parsed.success) {
      return errorResult(
        `${tool}: the responder returned an invalid response (expected {text, summary?})`,
      );
    }
    // Numbered previews cannot safely serve as exact search/replace input.
    if (tool === "read_file")
      return errorResult(
        "read_file: this browser cannot supply exact source. Update Accapo or open the project.",
        "browser_update_required",
      );
    // Re-emit only the validated text — never a passthrough of peer data.
    return textResult(parsed.data.text);
  };

  /**
   * Run one consent-gated VERSION-FILE tool over the control mailbox (B4). Same
   * consent-refusal mapping as runContentTool, but the two ops have DISTINCT
   * result shapes (a `{files, truncated}` metadata list vs a `{text}` body), so
   * each is validated against its own schema and re-emitted as VALIDATED picks
   * only — never a passthrough of peer data.
   */
  const runVersionFileTool = async (
    tool: "list_version_files" | "read_version_file",
    projectId: string,
    params: Record<string, unknown>,
  ): Promise<ReturnType<typeof jsonResult>> => {
    const outcome = await deps.rpc(tool, { projectId, ...params });
    if (!outcome.ok) {
      if (outcome.error.includes(CONSENT_REQUIRED_MARKER)) {
        return errorResult(consentRequiredError("get_version", projectId), "consent_required");
      }
      return errorResult(`get_version: ${outcome.error}`, outcome.code);
    }
    if (tool === "list_version_files") {
      const offset = Number(params["offset"]);
      const page = parsePage(outcome.result, versionFileEntrySchema, offset, CONTROL_TOOL_LIMITS.maxVersionEntries);
      if (page) return jsonResult({
        files: page.items.map(f => ({ path: escapeControlChars(f.path), size: f.size })),
        ...page.info,
      });
      if (offset) return errorResult("This browser cannot continue version files. Update Accapo.");
      const parsed = versionFilesResultSchema.safeParse(outcome.result);
      if (!parsed.success) {
        return errorResult(
          "get_version: the responder returned an invalid response (expected " +
            "{files: [{path, size}], truncated?})",
        );
      }
      // Re-emit only the validated picks: author-controlled paths get the same
      // control-char escape as list_files/list_versions (a crafted filename must
      // not fake new lines of output to a downstream model); zod capped lengths.
      const files = parsed.data.files.map((f) => ({
        path: escapeControlChars(f.path),
        size: f.size,
      }));
      return jsonResult({ files, truncated: parsed.data.truncated === true });
    }
    const parsed = versionFileTextSchema.safeParse(outcome.result);
    if (!parsed.success) {
      return errorResult(
        "get_version: the responder returned an invalid response (expected {text})",
      );
    }
    return textResult(parsed.data.text);
  };

  /**
   * Run the consent-gated `request_restore_version` tool over the control mailbox
   * (B3). Consent stays a REFUSAL (mapped to the clean "grant it in Settings"
   * error). Every other DOMAIN outcome rides on `ok:true` as a STRUCTURED status
   * (C2) — `restore_proposed` (a proposal was published for the human's Accept),
   * `no_changes`, `not_open`, `unknown_version`, `too_large`, `conflict` — so the
   * agent learns WHY rather than getting one flattened "refused" line. The kernel
   * NEVER mutates; it relays only the VALIDATED status + a kernel-local human
   * message per status; an invalid/unknown status is refused, never relayed, so a
   * peer can't fake an "applied" claim.
   */
  const restoreStatusMessage: Record<string, string> = {
    restore_proposed:
      "A restore proposal was published — open Galley and Accept it (the compare card) to apply it.",
    no_changes: "The project already matches that version — nothing to restore.",
    not_open: "That project is not open in Galley — open it there, then retry.",
    unknown_version: "No such version for that project.",
    too_large: "That version is too large to restore atomically — too many changed files.",
    conflict:
      "The project has duplicate file paths, so the restore is ambiguous — resolve the duplicates in Galley, then retry.",
  };
  const runRestoreVersionTool = async (
    projectId: string,
    versionId: string,
  ): Promise<ReturnType<typeof jsonResult>> => {
    const outcome = await deps.rpc("request_restore_version", { projectId, versionId });
    if (!outcome.ok) {
      // Consent is the ONLY refusal path here (kept a refusal to avoid an
      // existence oracle); everything else is a structured ok:true status below.
      if (outcome.error.includes(CONSENT_REQUIRED_MARKER)) {
        return errorResult(consentRequiredError("request_restore", projectId), "consent_required");
      }
      return errorResult(`request_restore: ${outcome.error}`, outcome.code);
    }
    const parsed = restoreVersionResultSchema.safeParse(outcome.result);
    if (!parsed.success) {
      return errorResult(
        "request_restore: the responder returned an invalid response (expected " +
          "{status:'restore_proposed'|'no_changes'|'not_open'|'unknown_version'|'too_large'|'conflict', proposalId?})",
      );
    }
    // Re-emit only the validated picks (drop any extra peer fields) + a local
    // human message so the agent can act on the outcome without parsing raw text.
    return jsonResult({
      status: parsed.data.status,
      message: restoreStatusMessage[parsed.data.status] ?? "",
      ...(parsed.data.proposalId !== undefined ? { proposalId: parsed.data.proposalId } : {}),
    });
  };

  const consentNote =
    " Requires the per-project file-access grant in Galley (Settings → Agent Access, " +
    "session-scoped); without it this fails with a consent-required error. Read-only.";

  // --- The consent-gated READ-ONLY content tools (#1 slice 1) --------------
  // Descriptions come from the shared registry specs (the same text the in-app
  // agent sees), plus the consent note. They answer through the browser for
  // ANY granted project, whether or not this session has one open. `list_files`
  // `search_project` and `read_file` are not here: they are project tools (registered below),
  // which fall back to this same browser route for a project that is not open.

  server.registerTool(
    "list_bibliography",
    {
      title: "List a granted project's bibliography",
      description: registryDescription("list_bibliography") + consentNote,
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: { project: projectArg },
    },
    async ({ project }) => runContentTool("list_bibliography", project, {}),
  );

  // --- The consent-gated READ-ONLY version-file tools (B4) -----------------
  // Read a past NAMED VERSION's files. Same per-project file-access grant as the
  // other content tools; metadata-shaped results (list) or one file's text (read),
  // bounded the same way and re-emitted as validated JSON. READ-ONLY — never a
  // restore, which uses the explicit review flow below.

  registerVersionReaders(server, "paired", {
    async list(projectId, offset) {
      const outcome = await deps.rpc("list_versions", { projectId, offset });
      if (!outcome.ok) return errorResult(`list_versions: ${outcome.error}`, outcome.code);
      const page = parsePage(outcome.result, versionEntrySchema, offset, CONTROL_TOOL_LIMITS.maxVersionEntries, true);
      if (!page) return errorResult("list_versions: the responder returned an invalid response or cannot continue this page");
      const versions = page.items
        .map((v) => ({
          id: v.id,
          // Author-controlled name/message: same control-char escape as above.
          name: escapeControlChars(v.name),
          ...(v.message !== undefined ? { message: escapeControlChars(v.message) } : {}),
          ...(v.createdAt !== undefined ? { createdAt: v.createdAt } : {}),
        }));
      return jsonResult({
        projectId,
        versions,
        ...page.info,
      });
    },
    get: (project, versionId, path, offset) => path === undefined
      ? runVersionFileTool("list_version_files", project, { versionId, offset })
      : runVersionFileTool("read_version_file", project, { versionId, path }),
  });

  // --- The consent-gated RESTORE-REQUEST tool (B3) -------------------------
  // REQUEST restoring a project to a past named version. This is NEVER a direct
  // mutation (ADR-0021): the browser computes the diff (live project → the target
  // version) and PUBLISHES it as a normal file proposal for the human's explicit
  // Accept (the compare/review card). The kernel only TRIGGERS the proposal and
  // relays the structured outcome. Same per-project file-access grant as the other
  // content tools.

  server.registerTool(
    "request_restore",
    {
      title: "Request restoring a project to a named version",
      description:
        "Asks Galley to RESTORE a project to one of its past named versions. This NEVER changes " +
        "anything directly: the browser computes the difference between the project's current " +
        "files and the version's files and publishes it as a normal proposal that a human must " +
        "review and Accept (the compare card). Returns { status: 'restore_proposed', proposalId } " +
        "when a proposal was created, or { status: 'no_changes' } when the project already matches " +
        "the version. The project must be OPEN in Galley and file access granted for it." +
        consentNote,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: { project: projectArg, versionId: versionIdArg },
    },
    async ({ project, versionId }) => runRestoreVersionTool(project, versionId),
  );

  // --- The project tools: ONE static list (ADR-0033 §5) ----------------------
  // Same names and input shapes as the hosted connector's. They are registered
  // once, here, and `bound` decides per call what they answer: the attached
  // session for the open project, a structured refusal otherwise.
  const notOpen = (): { refusal: ToolResult } => ({
    refusal: jsonResult(
      bound === undefined
        ? {
            status: "no_project_attached",
            message:
              "Call open_project with this project first; a person approves it in Galley.",
          }
        : {
            status: "already_open",
            projectId: bound.projectId,
            message:
              "this kernel session is already bound to another project — restart the kernel to " +
              "work on a different one",
          },
    ),
  });
  registerProjectTools(
    server,
    (project) => (bound?.projectId === project ? bound.attachment : notOpen()),
    // A project that is not open here can still be READ through the browser,
    // under its per-project file-access grant.
    { readElsewhere: (tool, project, params) => runContentTool(tool, project, params) },
  );
  // A1 export channel: needs the open project's blob channel (the real ws join
  // always mints one; a sync-only test injection may not).
  registerExportDocumentTool(server, {
    rpc: deps.rpc,
    blob: (project) => {
      if (bound?.projectId !== project) return notOpen();
      return (
        bound.session.blob ?? {
          refusal: errorResult("export_document: this session has no secure byte channel"),
        }
      );
    },
  });
  server.registerTool(
    "list_projects",projectsSpec,
    async ({ cursor }) => {
      const offset = Number(cursor ?? 0);
      const outcome = await deps.rpc("list_projects", { offset });
      if (!outcome.ok) return errorResult(`list_projects: ${outcome.error}`, outcome.code);
      const page = parsePage(outcome.result, projectEntrySchema, offset, CONTROL_TOOL_LIMITS.maxProjectEntries, true);
      if (!page) return errorResult("list_projects: the responder returned an invalid response or cannot continue this page");
      const projects = page.items
        .map((p) => ({
          projectId: p.projectId,
          // Author-controlled name: escape control chars so a crafted name can't
          // fake new "lines" of output to a downstream model (one echo policy with
          // the project-tool path's sanitizeEcho; zod already caps the length).
          name: escapeControlChars(p.name),
          ...(p.lastModified !== undefined ? { lastModified: p.lastModified } : {}),
        }));
      return jsonResult({
        projects,
        ...page.info,
        capabilities:{...capabilities,contractVersion:CONTRACT_VERSION},
      });
    },
  );

  // create_project (F1) is a CONTROL-mode tool (sibling of list_projects):
  // available before any open_project bind, gated ONLY by the Agent Access
  // pairing — there is no pre-existing project to grant per-project content
  // consent on. The browser is the project-library authority; the kernel only
  // relays + validates.
  server.registerTool(
    "create_project",
    {
      title: "Create a new Galley project",
      description:
        "Asks the browser (the project-library authority) to create a brand-new, empty project " +
        "with the given name and add it to the library. Returns its { projectId, name }. The " +
        "project opens with blank starter content the first time a human opens it in Galley. " +
        "Requires Galley open with Agent Access enabled; fails with a timeout otherwise.",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: {
        name: z
          .string()
          .min(1)
          .max(CONTROL_TOOL_LIMITS.maxNameChars)
          .describe("A name for the new project (shown in the Galley project library)."),
      },
    },
    async ({ name }) => {
      const outcome = await deps.rpc("create_project", { name });
      if (!outcome.ok) return errorResult(`create_project: ${outcome.error}`, outcome.code);
      const parsed = createProjectResultSchema.safeParse(outcome.result);
      if (!parsed.success) {
        return errorResult(
          "create_project: the responder returned an invalid response (expected {projectId, name})",
        );
      }
      // Re-emit only the validated picks; the author-controlled name gets the same
      // control-char escape as list_projects (a crafted name must not fake new
      // "lines" of output to a downstream model; zod already capped the length).
      return jsonResult({
        projectId: parsed.data.projectId,
        name: escapeControlChars(parsed.data.name),
        projectPath: `/p/${encodeURIComponent(parsed.data.projectId)}`,
        nextAction: "open_project",
        message: "Call open_project next: Galley asks the person to approve, then switches its tab to this project.",
      });
    },
  );

  server.registerTool(
    "open_project",
    {
      title: "Open a project (the browser shares it; this session joins it)",
      description:
        "Asks the browser to OPEN a project. The paired Galley tab shows the person one approval " +
        "dialog; if the project is not the one on screen, approving also switches the tab to it. " +
        "The browser then mints a fresh share room and this kernel joins it — after which the project " +
        "tools (list_files, read_file, get_context, propose_changes, compile, " +
        "export_document) answer for that project. ONE project per kernel session: " +
        "reopening the same project reuses its approved access; restart the kernel to switch projects.",
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema: { project: projectArg },
    },
    async ({ project: projectId }) => {
      if (bound !== undefined) {
        if (bound.projectId === projectId) {
          return jsonResult({
            status: "opened",
            projectId,
            mainFile: bound.attachment.surface.mainPath,
            reused: true,
            liveness: bound.session.liveness?.(),
            message: "this session is already attached to the approved project",
          });
        }
        return jsonResult({
          status: "already_open",
          projectId: bound.projectId,
          message:
            "this kernel session is already bound to a project — restart the kernel to open " +
            "a different one",
        });
      }
      if (opening) {
        return jsonResult({
          status: "open_in_progress",
          message: "another open_project call is in flight — wait for it to settle",
        });
      }
      opening = true;
      try {
        // Longer RPC budget than the metadata rpcs: the browser blocks on a
        // human consent modal before it can answer (#16.3).
        const outcome = await deps.rpc(
          "open_project",
          { projectId },
          deps.openProjectRpcTimeoutMs ?? OPEN_PROJECT_RPC_TIMEOUT_MS,
        );
        if (!outcome.ok) {
          if (outcome.error === OPEN_PROJECT_REQUIRED_REFUSAL) {
            return jsonResult({
              status: "open_required",
              projectId,
              projectPath: `/p/${encodeURIComponent(projectId)}`,
              message: "Galley could not switch to this project by itself. Open it in the paired Galley tab (the one with Agent Access enabled, not a new tab), then retry.",
            });
          }
          return errorResult(`open_project: ${outcome.error}`, outcome.code);
        }
        const parsed = openProjectSchema.safeParse(outcome.result);
        if (!parsed.success) {
          return errorResult(
            "open_project: the responder returned an invalid response (expected " +
              "{syncUrl, room, projectId, mainFile, grantId})",
          );
        }
        const handoff = parsed.data;

        // The responder must echo the project we asked for — a swap is refused.
        if (handoff.projectId !== projectId) {
          return errorResult(
            "open_project: the responder answered for a DIFFERENT project id — refusing the handoff",
          );
        }
        const roomViolation = projectRoomViolation(handoff.room, deps.controlRoom);
        if (roomViolation !== null) return errorResult(`open_project: ${roomViolation}`);
        const urlViolation = projectSyncUrlViolation(handoff.syncUrl, deps.configuredSyncUrl);
        if (urlViolation !== null) return errorResult(`open_project: ${urlViolation}`);
        const mainFile = handoff.mainFile.startsWith("/")
          ? handoff.mainFile
          : `/${handoff.mainFile}`;
        if (!isSafeProjectPath(mainFile)) {
          return errorResult(
            "open_project: the responder returned an unsafe mainFile path — refusing the handoff",
          );
        }
        // The per-grant token (ADR-0023 §1): fail closed on a missing/oversized/
        // bad-charset grantId — the session binds it for proposal signing, and a
        // malformed value would derive a mismatched key. The browser validated it
        // too; the kernel is the second wall (responder is just another peer).
        const grantViolation = projectGrantViolation(handoff.grantId);
        if (grantViolation !== null) return errorResult(`open_project: ${grantViolation}`);

        // Join the project room with the EXISTING per-project machinery, binding
        // the validated grantId + the full scope + the pairing secret so the
        // session SIGNS every proposal it publishes (ADR-0023 §1). The browser
        // re-derives the same key from the same responseKey + scope to verify.
        const session = joinProject({
          ...(deps.readLimits ? { readLimits: deps.readLimits } : {}),
          syncUrl: handoff.syncUrl.replace(/\/+$/, ""),
          room: handoff.room,
          filePath: mainFile,
          grantId: handoff.grantId,
          controlRoom: deps.controlRoom,
          projectId,
          responseKey: deps.responseKey,
          ...(deps.reserveProposalSequence !== undefined
            ? { reserveProposalSequence: deps.reserveProposalSequence }
            : {}),
        });
        try {
          await session.whenFileReady(deps.projectReadyTimeoutMs ?? 15_000);
        } catch {
          session.destroy();
          // GENERIC on purpose (Security round 2, finding 2): the share room is
          // a capability that must reach neither the MCP client nor any log,
          // and the underlying advice is about --room and --file. No err.message echo.
          return errorResult(
            "open_project: the project room did not become ready in time (the project's main " +
              "file never replicated) — make sure the project stayed open in Galley, then retry",
          );
        }
        const attachment: ProjectAttachment = {
          surface: session.surface,
          // ADR-0024 §1: per-project results carry honest room-derived liveness.
          liveness: () => session.liveness(),
          ...(deps.compileService !== undefined ? { compileService: deps.compileService } : {}),
          // Live builds prefer loopback. Browser scratch checks can also resolve local assets.
          compileBrowser: buildBrowserCompiler({ rpc: deps.rpc, projectId }),
          // A2 binary upload: wire the create-binary upload seam ONLY when this
          // join minted a blob channel (the real ws path always does; a sync-only
          // test injection may not). Both the control RPC (expect_blob) and the
          // session blob channel (putBlob) are in scope here. Absent → propose_changes
          // refuses create-binary ops with `binary_unsupported`.
          ...(session.blob !== undefined
            ? {
                uploadBinary: buildBinaryUploader({
                  rpc: deps.rpc,
                  blob: session.blob,
                  projectId,
                }),
                // C1b: the release seam frees a failed upload's browser reservation.
                releaseBinary: buildBinaryReleaser({ rpc: deps.rpc, projectId }),
              }
            : {}),
        };
        // From here on the project tools (registered once, above) answer for it.
        bound = { projectId, room: handoff.room, session, attachment };
        return jsonResult({
          status: "opened",
          projectId,
          mainFile,
          message:
            "project opened — list_files, read_file, get_context, propose_changes, " +
            "compile and export_document now answer for it; pass this projectId as `project`",
        });
      } finally {
        opening = false;
      }
    },
  );

  return () => ({
    relayConnected: deps.relayConnected?.(),
    openProject: bound
      ? { projectId: bound.projectId, ...bound.session.liveness?.() }
      : null,
  });
}
