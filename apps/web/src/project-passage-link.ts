import { withBase } from "./base.js";
import { routeHref } from "./router.js";

const PASSAGE_PREFIX = "#passage?";

export function projectPassageHref(
  projectId: string,
  path: string,
  offset: number,
): string {
  const params = new URLSearchParams({ file: path, at: String(offset) });
  return withBase(
    routeHref({ kind: "project", id: projectId }) + PASSAGE_PREFIX + params,
  );
}

export function readProjectPassage(
  hash: string,
): { path: string; offset: number } | null {
  if (!hash.startsWith(PASSAGE_PREFIX)) return null;
  const params = new URLSearchParams(hash.slice(PASSAGE_PREFIX.length));
  const path = params.get("file");
  const at = params.get("at");
  if (!path || !at || !/^\d+$/.test(at)) return null;
  const offset = Number(at);
  if (!Number.isSafeInteger(offset)) return null;
  return { path: "/" + path.replace(/^\/+/, ""), offset };
}
