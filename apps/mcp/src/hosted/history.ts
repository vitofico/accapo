/** Hosted history is explicitly scoped to the connected room. Never expose a
 * room capability, open the relay's files, or treat a checkpoint as a named save. */
import type { ToolSink } from "../catalog.js";
import { z } from "zod";
import { CollabProject, restoreDoc, sha256Hex } from "@galley/collab";
import {
  foldConnectorActivity,
  type FsConnectorActivityLog,
  type FsConnectorCheckpoints,
} from "@galley/persistence";
import {
  isConnectorCheckpointId,
  isReservedProjectPath,
  isSafeProjectPath,
} from "@galley/shared";
import {
  errorResult,
  jsonResult,
  textResult,
  type ToolResult,
} from "../read-tools.js";
import { registerVersionReaders } from "../version-export.js";
import type { HostedToolDeps } from "./tools.js";

type Source = "relay" | "connector";
type TextFile = { path: string; text: string };
interface Reader {
  list(room: string): Promise<string[]>;
  read(room: string, id: string): Promise<TextFile[]>;
}
export type HostedHistory = Partial<Record<Source, Reader>>;

const maxHistoryBytes = 64 * 1024 * 1024;
const pageSize = 200;
const maxFileChars = 24_000;
const maxPathChars = 1024;

export function connectorHistory(
  checkpoints: Pick<FsConnectorCheckpoints, "list" | "read">,
  activity: Pick<FsConnectorActivityLog, "read">,
): Reader {
  async function list(room: string) {
    const [ids, events] = await Promise.all([
      checkpoints.list(room),
      activity.read(room),
    ]);
    const visible = new Set(
      foldConnectorActivity(events)
        .filter((change) => change.state !== "conflict")
        .map((change) => change.checkpointId),
    );
    return ids.filter((id) => visible.has(id));
  }
  return {
    list,
    async read(room, id) {
      if (!(await list(room)).includes(id)) throw Error("Unknown checkpoint");
      const bytes = await checkpoints.read(room, id);
      if (!bytes) throw Error("Checkpoint unavailable");
      return z
        .object({
          version: z.literal(1),
          files: z.array(z.object({ path: z.string(), text: z.string() })),
        })
        .parse(JSON.parse(new TextDecoder().decode(bytes))).files;
    },
  };
}

/** Mirror the existing authorized history GET API. The URL comes from the
 * configured relay, the fresh grant and a strict checkpoint id only. */
export function relayHistory(
  syncUrl: string,
  request: typeof fetch = fetch,
): Reader {
  async function get(room: string, id?: string) {
    if (
      !/^[A-Za-z0-9_-]{1,128}$/.test(room) ||
      (id !== undefined && !isConnectorCheckpointId(id))
    )
      throw Error("Invalid history target");
    const base = new URL(syncUrl);
    base.protocol = base.protocol === "wss:" ? "https:" : "http:";
    base.pathname =
      base.pathname.replace(/\/+$/, "") +
      "/history/" +
      room +
      (id ? "/" + id : "");
    const res = await request(base, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw Error("History unavailable");
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > (id ? maxHistoryBytes : 256 * 1024))
          throw Error("History exceeds limit");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return Buffer.concat(chunks, total);
  }
  return {
    async list(room) {
      const items = z
        .array(
          z.object({
            id: z.string().refine(isConnectorCheckpointId),
            size: z.number().int().nonnegative().max(maxHistoryBytes),
          }),
        )
        .max(1000)
        .parse(JSON.parse((await get(room)).toString("utf8")));
      return items.map(({ id }) => id);
    },
    async read(room, id) {
      const bytes = await get(room, id);
      if ((await sha256Hex(bytes)) !== id.slice(14))
        throw Error("Invalid checkpoint");
      const replica = new CollabProject(restoreDoc(bytes));
      try {
        const view = replica.previewSnapshot();
        if (!view || view.duplicatePaths.length)
          throw Error("Ambiguous checkpoint");
        return view.files;
      } finally {
        replica.destroy();
      }
    },
  };
}

function canonical(path: string) {
  return path.startsWith("/") ? path : "/" + path;
}

/** Whether cutting `text` at `index` would separate the two halves of one character. */
function splitsPair(text: string, index: number) {
  return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(
    text.slice(index - 1, index + 1),
  );
}

export function registerHostedHistory(server: ToolSink, deps: HostedToolDeps) {
  async function authorized(
    projectId: string,
    run: (history: HostedHistory, room: string) => Promise<ToolResult>,
  ) {
    const refused = () =>
      errorResult(
        "History unavailable. Check access to the project and the retained checkpoint.",
      );
    try {
      const grant = (await deps.listProjects()).find(
        (p) => p.projectId === projectId,
      );
      if (!grant || !deps.stillAuthorized) return refused();
      if (!deps.history)
        return jsonResult({
          status: "not_configured",
          message: "Hosted history is unavailable.",
        });
      const { roomId: room, connectedAtMs } = grant;
      const result = await run(deps.history, room);
      const current = (await deps.listProjects()).find(
        (p) => p.projectId === projectId,
      );
      if (
        current?.roomId !== room ||
        current.connectedAtMs !== connectedAtMs ||
        !(await deps.stillAuthorized())
      )
        return refused();
      return result;
    } catch {
      return refused();
    }
  }

  async function list(project: string, offset: number) {
    return authorized(project, async (history, room) => {
      const unavailable: Source[] = [];
      const versions = (
        await Promise.all(
          (["relay", "connector"] as const).map(async (source) => {
            try {
              const store = history[source];
              if (!store) return [];
              const ids = await store.list(room);
              return ids.map((id) => ({
                id: source + ":" + id,
                source,
                createdAt: Number(id.slice(0, 13)),
                name:
                  source === "relay"
                    ? "Hosted relay checkpoint"
                    : "Before a connector Auto change",
              }));
            } catch {
              unavailable.push(source);
              return [];
            }
          }),
        )
      )
        .flat()
        .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
      const end = offset + pageSize;
      return jsonResult({
        projectId: project,
        versions: versions.slice(offset, end),
        truncated: versions.length > end,
        ...(versions.length > end ? { nextCursor: String(end) } : {}),
        incomplete: unavailable.length > 0,
        unavailable,
      });
    });
  }

  async function inspect(
    project: string,
    versionId: string,
    requested?: string,
    offset = 0,
  ) {
    return authorized(project, async (history, room) => {
      const [source, id, ...extra] = versionId.split(":");
      if (
        (source !== "connector" && source !== "relay") ||
        extra.length ||
        !isConnectorCheckpointId(id)
      )
        return errorResult("Use a server checkpoint ID from list_versions.");
      const store = history[source];
      if (!store) return errorResult("This checkpoint source is unavailable.");
      const target = requested === undefined ? undefined : canonical(requested);
      if (
        target !== undefined &&
        (!isSafeProjectPath(target) || target.length > maxPathChars)
      )
        return errorResult("Unsupported project file path.");
      const files = new Map<string, string>();
      for (const file of await store.read(room, id)) {
        const p = canonical(file.path);
        if (isReservedProjectPath(p)) continue;
        if (!isSafeProjectPath(p) || p.length > maxPathChars || files.has(p))
          throw Error("Invalid tree");
        files.set(p, file.text);
      }
      if (target !== undefined) {
        const text = files.get(target);
        if (text === undefined)
          return errorResult("No text file at that path in this checkpoint.");
        if (offset === 0 && text.length <= maxFileChars)
          return textResult(text);
        if (offset >= text.length || splitsPair(text, offset))
          return errorResult(
            "Pass nextCursor from the preceding page of this file.",
          );
        let end = Math.min(offset + maxFileChars, text.length);
        if (splitsPair(text, end)) end--;
        return jsonResult({
          text: text.slice(offset, end),
          ...(end < text.length ? { nextCursor: String(end) } : {}),
        });
      }
      const end = offset + pageSize;
      return jsonResult({
        files: [...files.keys()]
          .sort()
          .slice(offset, end)
          .map((path) => ({ path, size: files.get(path)!.length })),
        truncated: files.size > end,
        ...(files.size > end ? { nextCursor: String(end) } : {}),
      });
    });
  }

  registerVersionReaders(server, "hosted", { list, get: inspect });
}
