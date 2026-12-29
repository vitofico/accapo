import { SERVER_VERSION, type ToolSink } from "./catalog.js";
import { projectParam, registerProjectReads } from "./project-tools.js";
import { importFilesTool, prepareImport } from "./import-files.js";
import { localOperation, prepareProposal, proposalSpec, textOperation } from "./proposal-tools.js";
import {
  FILE_PROPOSAL_LIMITS,
  inferMime,
  sha256Hex,
  type FileProposalOp,
} from "@galley/collab";
import type { Diagnostic } from "@galley/shared";
import { open as fsOpen, stat as fsStat } from "node:fs/promises";
import { isAbsolute as pathIsAbsolute } from "node:path";
import type { CompileService } from "./compile-client.js";
import {
  buildTextOp,
  claimPath,
  refuseLivePath,
} from "./propose-build.js";
import { STALE_PREVIEW } from "./scratch-tools.js";
import { StalePreviewError, type ToolSurface } from "./surface.js";
import {
  errorResult,
  jsonResult,
  textResult,
  withLiveness,
  type ToolResult,
} from "./read-tools.js";
import { ProjectNotReadyError, type Liveness } from "./session.js";

/**
 * The Galley MCP local kernel (#16.1, ADR-0020): the LOCAL BRIDGE.
 *
 * A LOCAL stdio MCP server that joins a shared project's Yjs room as a peer
 * (session.ts) and serves its tools over a WRAPPED capability surface
 * (surface.ts) that can only read file text and write pending-proposal records.
 *
 * The project tools carry the SAME names and input shapes as the hosted
 * connector's (hosted/tools.ts, ADR-0033 §5), so one set of instructions works
 * on both ways in: every call names its `project`, a projectId from
 * `list_projects`.
 *
 *   - `list_files` / `read_file` (#16.2a): READ-ONLY context, bounded by
 *     READ_LIMITS (surface.ts). An over-cap file is refused, never dumped.
 *   - `get_context` (#16.2b): retrieval-aware READ-ONLY context across the
 *     whole project, with provenance and honest skip/truncation accounting.
 *   - `propose_changes` never mutates file text. It applies the
 *     agent's search/replace contract to a scratch copy and publishes a
 *     pending-proposal record. The browser's review gate (or its own
 *     auto-accept, ADR-0023) is the only path that can land it.
 *   - `compile` type-checks through the configured loopback compile service,
 *     else through the paired browser's preview compiler.
 *
 * The tool list is STATIC: a tool whose project this session is not attached
 * to answers with a structured refusal. An unconfigured local server
 * exposes only `get_capabilities`. Failure discipline:
 * operational failures are `isError` results with an honest one-line message,
 * never a stack; contract failures (`edit_failed` etc.) are structured DATA the
 * client model uses to retry.
 */
export const GALLEY_MCP_SERVER_NAME = "galley";
export const GALLEY_MCP_SERVER_VERSION = SERVER_VERSION;

/** What serves one attached project's tools. */
export interface KernelTools {
  surface: ToolSurface;
  /** Optional loopback compiler. Paired sessions also have a browser route. */
  compileService?: CompileService;
  /**
   * Browser diagnostics for live builds when loopback is absent, and for
   * isolated scratch checks when loopback is absent or local assets are needed.
   * Scratch checks require a matching digest. PDF bytes use export_document.
   */
  compileBrowser?: (scratch?: import("./scratch-tools.js").ScratchRequest) => Promise<
    | { ok: boolean; pageCount: number | null; diagnostics: Diagnostic[]; scratchDigest?:string }
    | { error: string; code?: string }
    | { unavailable: true }
  >;
  /**
   * Honest, room-derived liveness (ADR-0024 §1). When supplied, server.ts MERGES
   * the current {@link Liveness} into EVERY per-project tool result, and
   * `propose_*` downgrade their status to `pending_review_unwatched` when no
   * browser is attached. ABSENT (the existing surface-only path used by the unit
   * fixtures) → results are byte-for-byte as before — additive + default-safe.
   * Read on demand so each call reflects the live roster, never a stale snapshot.
   */
  liveness?: () => Liveness;
  /**
   * Readiness gate for a session that serves BEFORE its file has replicated
   * (per-project mode starts answering MCP at once, so a client can connect and
   * list tools with no Galley open). Every per-project tool awaits it before
   * touching the surface, so no call ever reads a half-synced replica; a
   * rejection becomes that call's one-line isError result. ABSENT → no wait
   * (control mode attaches only after the file is ready).
   */
  whenReady?: () => Promise<void>;
  /**
   * Binary upload seam (A2) — push image bytes to the browser over the
   * galley-blob-v1 channel and return the content-addressed pointer. The kernel
   * is the SENDER: per call it computes `hash = sha256(bytes)` + `size`, asks the
   * browser to RESERVE inbound capacity (the `expect_blob` control RPC), then
   * `putBlob`s the bytes (resolving only on the browser's verified COMPLETE).
   * Returns the `{hash,size,mime}` pointer on success, or a STRUCTURED reason
   * (`blob_too_large` / `browser_unavailable` / `blob_quota_exceeded` / `push_failed`) on failure — the
   * propose_changes handler publishes NO proposal if any upload fails. ABSENT (a
   * local/sync-only join with no blob channel) → propose_changes refuses any
   * create-binary op with `binary_unsupported`, leaving text-only behavior
   * byte-for-byte unchanged.
   */
  uploadBinary?: (
    bytes: Uint8Array,
    mime: string,
  ) => Promise<
    | { ok: true; hash: string; size: number; mime: string }
    | { ok: false; reason: "blob_too_large" | "browser_unavailable" | "blob_quota_exceeded" | "push_failed" | "binary_protocol_unsupported"; message: string }
  >;
  /**
   * Best-effort blob RELEASE seam (A2 / C1). When an upload fails partway through a
   * multi-binary proposal, or `publishFileProposal` throws AFTER bytes were
   * uploaded, the handler calls this with the hashes already pushed so the browser
   * can DROP the reservation + the stored-but-now-unreferenced bytes — bounding the
   * orphan/quota-pin. Best-effort: never awaited for correctness, errors swallowed.
   * Absent (no blob channel) → nothing to release.
   */
  releaseBinary?: (hashes: { hash: string; size: number }[]) => Promise<void>;
}

/** The live binding of one project to this session. Same shape as {@link KernelTools}. */
export type ProjectAttachment = KernelTools;

/**
 * Find what serves the project a call names (ADR-0033 §5: every call names its
 * project). Answers with the attachment, or with the result to send back when
 * this session does not serve that project. Read on every call, so the STATIC
 * tool list follows a project attaching and detaching.
 */
export type ProjectLookup = (
  project: string,
  tool: string,
) => ProjectAttachment | { refusal: ToolResult };

export interface ProjectToolOptions {
  allowBinary?: boolean;
  compiler?: boolean;
  /**
   * Read a project this session is NOT attached to. Control mode answers
   * through the browser, under that project's file-access grant; without this
   * seam the lookup's refusal is the answer.
   */
  readElsewhere?: (
    tool: "list_files" | "read_file" | "search_project",
    project: string,
    params: Record<string, unknown>,
  ) => Promise<ToolResult>;
}

/**
 * The projectId `list_projects` gives the ONE project of a kernel started on a
 * room (`--room`): the kernel knows the room, not the library's id for it.
 */
export const ROOM_PROJECT_ID = "current";

export { textResult, jsonResult, errorResult, type ToolResult };

/**
 * The honesty note (ADR-0024 §1) attached to a propose_* result when no browser
 * is attached to review it. The proposal is still published — a browser may
 * attach later — but the agent is told nobody is watching so it can ask the user
 * to open the project.
 */
const UNWATCHED_NOTE =
  "published, but no browser is attached to review — ask the user to open the project in Galley";


/**
 * Decode a STRICT, CANONICAL base64 string (A2-D2) → bytes, or null when it is not
 * canonical base64. `Buffer.from(s, "base64")` is lenient (it silently drops
 * invalid chars and tolerates wrong padding), so a forged/garbled payload would
 * decode to truncated bytes. We instead (1) reject any character outside the
 * base64 alphabet / padding, (2) decode, then (3) RE-ENCODE and require an EXACT
 * round-trip match — so only the one canonical encoding of the bytes is accepted.
 * Rejects the empty string (a create-binary op must carry content).
 */
function decodeStrictBase64(s: string): Uint8Array | null {
  if (s.length === 0) return null;
  // Canonical base64: groups of 4, alphabet [A-Za-z0-9+/], at most "==" / "=" of
  // padding only at the very end, and a length that is a multiple of 4.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  if (s.length % 4 !== 0) return null;
  let buf: Buffer;
  try {
    buf = Buffer.from(s, "base64");
  } catch {
    return null;
  }
  if (buf.length === 0) return null;
  // The injective check: the bytes must re-encode to EXACTLY the input (canonical
  // padding included), so a non-canonical/over-padded form is rejected.
  if (buf.toString("base64") !== s) return null;
  return new Uint8Array(buf);
}

/**
 * The DECODED byte length of a STRICT canonical base64 string WITHOUT decoding it
 * (A1 preflight — avoids materializing up to maxOps×64MiB of bytes just to reject
 * an over-cap request). Validates only the cheap structural shape (alphabet,
 * length%4, ≤2 trailing '='); returns the exact decoded length (`b64len/4*3` minus
 * the padding count) or null when the shape is not canonical base64. The full
 * round-trip `decodeStrictBase64` still runs later, on the survivors only, to catch
 * a non-canonical interior the shape regex can't (e.g. a non-zero tail-bit pattern).
 */
function strictBase64DecodedLength(s: string): number | null {
  if (s.length === 0) return null;
  if (s.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  const n = (s.length / 4) * 3 - pad;
  return n > 0 ? n : null;
}

/** A 64-zero placeholder hash for the PRE-upload aggregate gate (patched post-upload). */
const PLACEHOLDER_HASH = "0".repeat(64);

/**
 * How long an auto-accept-eligible propose_* call waits for the browser's
 * applier to flip the published proposal's status before answering
 * `pending_review` (ADR-0023): the applier runs in another peer's event loop,
 * so a signed proposal usually resolves within a render frame or two. The wait
 * is short — long enough to turn the common auto-apply into an honest
 * "applied", short enough never to stall the tool call on a closed tab.
 */
const AUTO_ACCEPT_AWAIT_MS = 750;

/**
 * Reshape a just-published propose_* result into an HONEST disposition.
 *
 * The unsigned/local path can never auto-apply (the browser authenticates a
 * signature it does not have), so it returns `pending_review` immediately with
 * wording that stays accurate. The signed/auto-accept path instead AWAITS the
 * browser's verdict (which replicates back as a `status` flip) and reports what
 * actually happened — `applied`, `rejected`, or, on no verdict in the window,
 * an honest `pending_review` that says the apply may still be in flight. The
 * caller supplies the per-path identity fields (filePath / ops) folded into
 * each branch's payload.
 */
async function proposalDisposition(
  surface: ToolSurface,
  kind: "single" | "file",
  proposalId: string,
  identity: Record<string, unknown>,
  liveness?: () => Liveness,
  reviewOnly = false,
): Promise<ToolResult> {
  // ADR-0024 §1: merge room liveness into every disposition, and when a
  // proposal lands in an UNWATCHED room (a browser may attach later, but none is
  // there now) report the honest `pending_review_unwatched` status with a note.
  // `applied` / `rejected` are left intact — a browser was demonstrably present
  // to act. The unwatched downgrade only ever applies to a `pending_review`
  // disposition. With no provider (the surface-only fixtures) the result is
  // byte-for-byte as before — additive + default-safe.
  const finish = (value: Record<string, unknown>): ToolResult => {
    const live = liveness?.();
    const unwatched = live !== undefined && !live.browserAttached;
    const downgrade = unwatched && value.status === "pending_review";
    const payload = downgrade
      ? { ...value, status: "pending_review_unwatched", note: UNWATCHED_NOTE }
      : value;
    return liveness === undefined ? jsonResult(payload) : jsonResult({ ...payload, liveness: live });
  };

  if (reviewOnly || !surface.autoAcceptEligible) {
    return finish({
      status: "pending_review",
      proposalId,
      ...identity,
      message:
        "Published to Galley — a human must Accept it in the review gate before the document changes.",
    });
  }
  const resolution = await surface.awaitProposalResolution(kind, proposalId, AUTO_ACCEPT_AWAIT_MS);
  if (resolution === "accepted") {
    return finish({
      status: "applied",
      proposalId,
      ...identity,
      // Status-factual: a fast HUMAN Accept flips a signed proposal to
      // "accepted" too, so don't claim the apply was automatic — only that the
      // document changed.
      message:
        "Accepted in Galley — the document has changed; re-read it (read_file / list_files) to see the result.",
    });
  }
  if (resolution === "rejected") {
    return finish({
      status: "rejected",
      proposalId,
      ...identity,
      message: "A human rejected this proposal in Galley; the document is unchanged.",
    });
  }
  // Timeout ≠ "will apply shortly": it can be a closed tab, a disarmed/forged
  // signature the applier ignored, or a conflict fallback to manual review.
  // Say only what is certain — published, no verdict yet, re-check.
  return finish({
    status: "pending_review",
    proposalId,
    ...identity,
    message:
      "Published to Galley (no accepted/rejected verdict within 750ms). Auto-accept may still be in flight, " +
      "or the proposal may await a manual Accept — re-check with get_proposal using proposalId.",
  });
}

/**
 * Register the project tools. The list is STATIC: `lookup` decides per call
 * whether this session serves the named project, so the same tools answer
 * before, during and after a project is attached (control mode, ADR-0021).
 */
export function registerProjectTools(
  server: ToolSink,
  lookup: ProjectLookup,
  options: ProjectToolOptions = {},
): void {
  // Resolve the attachment for one call, first waiting out its readiness gate
  // (if any). A failed gate throws, which the SDK returns as an isError result.
  const on = async (
    project: string,
    tool: string,
  ): Promise<ProjectAttachment | { refusal: ToolResult }> => {
    const found = lookup(project, tool);
    if (!("refusal" in found)) {
      try { await found.whenReady?.(); }
      catch (error) {
        return { refusal: error instanceof ProjectNotReadyError
          ? errorResult(error.message, error.code)
          : errorResult("The project has not replicated yet. Retry after sync.", "project_not_ready") };
      }
    }
    return found;
  };

  registerProjectReads(server, async (tool, project, run, params) => {
    const att = await on(project, tool);
    if (!("refusal" in att)) return run(att);
    if (params && options.readElsewhere && (tool==="read_file" || tool==="list_files" || tool==="search_project"))
      return options.readElsewhere(tool,project,params);
    return att.refusal;
  },{compiler:options.compiler??true,browserBibliography:!!options.readElsewhere});

  server.registerTool("import_files", importFilesTool, async args => {
    const att = await on(args.project, "import_files");
    if ("refusal" in att) return att.refusal;
    const prepared = prepareImport(att.surface, args);
    if ("refusal" in prepared) return withLiveness(att, prepared.refusal);
    // Unsigned records are always manual, even when the session has a signer.
    const id = await att.surface.publishFileProposal(prepared.input, { reviewOnly: true });
    return proposalDisposition(att.surface, "file", id, prepared.identity, att.liveness, true);
  });

  server.registerTool(
    "propose_changes",
    proposalSpec(projectParam, options.allowBinary || options.readElsewhere ? localOperation : textOperation),
    async ({ project, request, ops, previewId, mailbox }) => {
      const att = await on(project, "propose_changes");
      if ("refusal" in att) return att.refusal;
      const surface = att.surface;
      // The fully-built op set, preserving the CALLER'S INPUT ORDER (A2-D3): each
      // entry is filled in below at the SAME index as its input op — a binary op's
      // pointer is patched in after upload, never appended out of order.
      const built: (FileProposalOp | null)[] = new Array(ops.length).fill(null);
      const seenPaths = new Set<string>();
      // A1: create-binary ops are PREFLIGHTED here (base64 shape + DECODED-LENGTH
      // only, no decode/hash/allocation) so the WHOLE proposal — path-safety, dup,
      // per-op + AGGREGATE text AND binary caps — is validated BEFORE any byte is
      // materialized. Only after the full gate passes are the survivors decoded →
      // hashed → uploaded (below), so an over-cap multi-binary request allocates
      // NOTHING. `b64` is the raw base64 string; `mime` is the caller-supplied one
      // (or undefined → inferred from the decoded bytes in the upload phase).
      const pendingBinary: {
        index: number;
        path: string;
        mime: string | undefined;
        // EITHER a base64 string to decode in the upload phase (create-binary)…
        // …OR a path to read once the aggregate byte budget passes.
        srcPath?: string;
        b64?: string;
        bytes?: Uint8Array;
        declaredLen: number;
      }[] = [];
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        // Every path is caller-supplied, so it must pass the same in-tree
        // safety gate the version store and mailbox enforce — fail BEFORE any
        // work, as data.
        const pathRefusal = claimPath(seenPaths, op.path);
        if (pathRefusal !== null) return withLiveness(att, pathRefusal);

        // Text ops (create / edit / rename / delete) are built by the code the
        // hosted connector shares; an edit's proposed text is computed from the
        // live file on a SCRATCH copy, never taken from the model.
        if (op.kind !== "create-binary" && op.kind !== "create-binary-path") {
          const text = buildTextOp(surface, op, seenPaths);
          if ("refusal" in text) return withLiveness(att, text.refusal);
          built[i] = text.op;
          continue;
        }
        const occupied = refuseLivePath(surface, op.path);
        if (occupied !== null) return withLiveness(att, occupied);

        if (op.kind === "create-binary") {
          // The kernel must have a blob channel to upload over — a local/sync-only
          // join has none, so refuse the create-binary op honestly (text-only
          // proposals are unaffected; this gate never fires without a binary op).
          if (att.uploadBinary === undefined) {
            return withLiveness(att, {
              status: "binary_unsupported",
              path: op.path,
              message: `No proposal was published: this session has no secure byte channel, so the binary file ${op.path} cannot be uploaded. Open the project with Agent Access to enable binary uploads.`,
            });
          }
          // A1 PREFLIGHT — validate the base64 SHAPE and compute the DECODED LENGTH
          // from the string WITHOUT decoding/hashing/allocating the bytes. This caps
          // each blob AND feeds the aggregate gate below, so an over-cap multi-binary
          // request is rejected with NO bytes ever materialized (no pre-gate DoS).
          // The actual decode + injective canonical check runs in the upload phase,
          // on the survivors only, after the whole proposal has passed.
          const declaredLen = strictBase64DecodedLength(op.bytes);
          if (declaredLen === null) {
            return withLiveness(att, {
              status: "invalid_bytes",
              path: op.path,
              message: `No proposal was published: the bytes for ${op.path} are not valid (canonical) base64.`,
            });
          }
          if (declaredLen > FILE_PROPOSAL_LIMITS.maxBlobBytes) {
            return withLiveness(att, {
              status: "blob_too_large",
              path: op.path,
              message: `No proposal was published: ${op.path} is ${declaredLen} bytes — the limit is ${FILE_PROPOSAL_LIMITS.maxBlobBytes}.`,
            });
          }
          // mime is inferred from the BYTES (magic numbers) in the upload phase when
          // the caller didn't supply one — preflight only knows a caller-supplied mime.
          pendingBinary.push({ index: i, path: op.path, b64: op.bytes, declaredLen, mime: op.mime });
          // PROVISIONAL pointer for the aggregate gate: a placeholder (valid-shape)
          // hash + the declared length + a placeholder mime. Patched with the real
          // {hash,size,mime} after upload; the gate only needs a well-formed shape
          // and the real declared SIZE to enforce the binary byte caps.
          built[i] = {
            kind: "create-binary",
            path: op.path,
            baseText: "",
            proposedText: "",
            blocks: [],
            binaryAsset: {
              type: "binary",
              hash: PLACEHOLDER_HASH,
              size: declaredLen,
              mime: op.mime ?? "application/octet-stream",
            },
          };
          continue;
        }

        if (op.kind === "create-binary-path") {
          // Same blob-channel requirement as create-binary: a local/sync-only join
          // has no uploader, so refuse honestly (nothing published).
          if (att.uploadBinary === undefined) {
            return withLiveness(att, {
              status: "binary_unsupported",
              path: op.path,
              message: `No proposal was published: this session has no secure byte channel, so the binary file ${op.path} cannot be uploaded. Open the project with Agent Access to enable binary uploads.`,
            });
          }
          // srcPath is a HOST filesystem path, NOT an in-tree project path. Require it
          // be absolute so the read is unambiguous (no dependence on the kernel's cwd)
          // and a relative-path typo can never silently resolve somewhere surprising.
          if (!pathIsAbsolute(op.srcPath)) {
            return withLiveness(att, {
              status: "invalid_src_path",
              path: op.path,
              message: `No proposal was published: srcPath for ${op.path} must be an absolute path on the machine running the Galley kernel.`,
            });
          }
          // Reject a directory (or non-regular file) BEFORE reading: stat first.
          let st;
          try {
            st = await fsStat(op.srcPath);
          } catch (err) {
            return withLiveness(att, {
              status: "src_unreadable",
              path: op.path,
              message: `No proposal was published: could not read ${op.srcPath} for ${op.path} — ${err instanceof Error ? err.message : String(err)}.`,
            });
          }
          if (!st.isFile()) {
            return withLiveness(att, {
              status: "src_unreadable",
              path: op.path,
              message: `No proposal was published: ${op.srcPath} for ${op.path} is not a regular file.`,
            });
          }
          // Cheap pre-read size cap from the stat size — refuse an over-cap file
          // WITHOUT reading its bytes (DoS posture matches the create-binary preflight).
          if (st.size > FILE_PROPOSAL_LIMITS.maxBlobBytes) {
            return withLiveness(att, {
              status: "blob_too_large",
              path: op.path,
              message: `No proposal was published: ${op.srcPath} is ${st.size} bytes — the limit is ${FILE_PROPOSAL_LIMITS.maxBlobBytes}.`,
            });
          }
          if (st.size === 0) {
            return withLiveness(att, {
              status: "src_unreadable", path: op.path,
              message: `No proposal was published: ${op.srcPath} for ${op.path} is empty.`,
            });
          }
          pendingBinary.push({ index: i, path: op.path, mime: op.mime, srcPath: op.srcPath, declaredLen: st.size });
          // PROVISIONAL pointer for the aggregate gate, identical shape to create-binary.
          built[i] = {
            kind: "create-binary",
            path: op.path,
            baseText: "",
            proposedText: "",
            blocks: [],
            binaryAsset: {
              type: "binary",
              hash: PLACEHOLDER_HASH,
              size: st.size,
              mime: op.mime ?? "application/octet-stream",
            },
          };
          continue;
        }

      }

      // Every slot is filled (the loop sets built[i] or returns) — assert + narrow.
      const fullySet: FileProposalOp[] = built.map((o) => o!);

      // A1: the FULL byte-exact aggregate gate (FILE_PROPOSAL_LIMITS — text caps,
      // total proposed text, total blocks, AND the aggregate BINARY-byte cap) runs
      // NOW, on the complete set WITH the (provisional) binary pointers, BEFORE any
      // upload. So a multi-binary request whose blobs sum over maxTotalBlobBytes is
      // rejected as proposal_too_large and uploads NOTHING.
      const prepared = prepareProposal(surface, request, fullySet, previewId, mailbox);
      if ("refusal" in prepared) return withLiveness(att, prepared.refusal);
      if (prepared.kind === "single") {
        let proposalId: string;
        try {
          proposalId = await surface.publishProposal(prepared.input, !!previewId);
        } catch (err) {
          if (err instanceof StalePreviewError) return withLiveness(att, STALE_PREVIEW);
          throw err;
        }
        return proposalDisposition(surface, "single", proposalId, prepared.identity, att.liveness);
      }
      // Read local sources only after the combined size check, before any upload.
      // Never allocate beyond the amount charged, even if a source grows.
      for (const b of pendingBinary) {
        if (!b.srcPath) continue;
        try {
          const handle = await fsOpen(b.srcPath, "r");
          try {
            const stat = await handle.stat();
            if (!stat.isFile() || stat.size !== b.declaredLen) throw Error("source changed");
            const bytes = Buffer.alloc(b.declaredLen);
            let offset = 0;
            while (offset < bytes.length) {
              const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
              if (!bytesRead) throw Error("source shortened");
              offset += bytesRead;
            }
            if ((await handle.stat()).size !== bytes.length) throw Error("source changed");
            b.bytes = bytes;
          } finally {
            await handle.close();
          }
        } catch {
          return withLiveness(att, {
            status: "src_unreadable", path: b.path,
            message: `No proposal was published: could not read ${b.path} or its size changed.`,
          });
        }
      }

      // A1/A2/C1: ONLY now — after the whole proposal validated — DECODE → HASH →
      // UPLOAD every binary blob (the decode/allocation happens here, on survivors
      // only). On ANY upload failure, BEST-EFFORT RELEASE the blobs we already
      // uploaded (release the browser's reservation + the stored-but-now-
      // unreferenced bytes) so a partial upload leaves no orphan/pin, then publish
      // NOTHING (binary + text ops compose atomically).
      const uploaded: { hash: string; size: number }[] = [];
      const releaseUploaded = async (): Promise<void> => {
        if (att.releaseBinary !== undefined && uploaded.length > 0) {
          await att.releaseBinary([...uploaded]).catch(() => {});
        }
      };
      for (const b of pendingBinary) {
        let bytes: Uint8Array;
        if (b.bytes !== undefined) {
          // create-binary-path: bytes already read from disk in the preflight loop.
          bytes = b.bytes;
        } else {
          // create-binary: decode the base64 NOW (the injective canonical round-trip
          // the preflight length-check could not do) — reject a non-canonical
          // interior, then re-assert the length matches what the aggregate gate was
          // charged. Release any prior uploads on rejection so a late bad op never
          // orphans an earlier blob.
          const decoded = decodeStrictBase64(b.b64!);
          if (decoded === null || decoded.length !== b.declaredLen) {
            await releaseUploaded();
            return withLiveness(att, {
              status: "invalid_bytes",
              path: b.path,
              message: `No proposal was published: the bytes for ${b.path} are not valid (canonical) base64.`,
            });
          }
          bytes = decoded;
        }
        const mime = b.mime ?? inferMime(bytes, b.path);
        // The content hash we EXPECT (content addressing) — computed here, on the
        // survivor's decoded bytes, so the uploader's echoed pointer is verified.
        const expectedHash = await sha256Hex(bytes);
        const r = await att.uploadBinary!(bytes, mime);
        if (!r.ok) {
          await releaseUploaded();
          return withLiveness(att, {
            status: r.reason,
            path: b.path,
            message: `No proposal was published: ${b.path} — ${r.message}`,
          });
        }
        // The uploaded pointer MUST match the bytes we hashed + size-gated; a
        // mismatch means the channel returned a different artifact — fail closed
        // and release everything uploaded so far rather than publish a pointer we
        // never validated.
        if (r.hash !== expectedHash || r.size !== bytes.length) {
          uploaded.push({ hash: r.hash, size: r.size });
          await releaseUploaded();
          return withLiveness(att, {
            status: "push_failed",
            path: b.path,
            message: `No proposal was published: ${b.path} — the uploaded bytes did not match the expected content hash.`,
          });
        }
        uploaded.push({ hash: r.hash, size: r.size });
        // Patch the final mime in place (the uploader echoes it; keep the slot/order).
        const slot = fullySet[b.index]!;
        if (slot.kind === "create-binary") {
          slot.binaryAsset = { type: "binary", hash: r.hash, size: r.size, mime: r.mime };
        }
      }

      let proposalId: string;
      try {
        proposalId = await surface.publishFileProposal(prepared.input, { guardPreview: !!previewId });
      } catch (err) {
        if (err instanceof StalePreviewError) return withLiveness(att, STALE_PREVIEW);
        // C1: publish threw AFTER the bytes were uploaded — release the orphaned
        // blobs (best-effort) so they don't pin the browser store/quota, then fail.
        await releaseUploaded();
        return withLiveness(att, {
          status: "publish_failed",
          message: `No proposal was published: ${err instanceof Error ? err.message : String(err)}.`,
        });
      }
      // The publish side-effect above is byte-for-byte unchanged; we only
      // report the proposal's HONEST disposition (ADR-0023) with ADR-0024 §1
      // liveness merged in — pending downgrades to pending_review_unwatched
      // when no browser is attached to review the change set.
      return proposalDisposition(
        surface,
        "file",
        proposalId,
        prepared.identity,
        att.liveness,
      );
    },
  );

}
