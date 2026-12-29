import type { Project } from "@galley/shared";
import { projectSearchKey } from "./ui-locale.js";

export interface Collection {
  name: string;
  ids: string[];
}
export interface Desk {
  collections: Collection[];
  pins: string[];
  opened: string[];
  gallery: boolean;
  collapsed: boolean;
  hideRecent: boolean;
}
export interface Criteria {
  section: string;
  ownership: "any" | "mine" | "shared";
  storage: "any" | "device" | "server" | "remote" | "attention";
  days: 0 | 7 | 30 | 90;
}

export const standard: Criteria = {
  section: "all",
  ownership: "any",
  storage: "any",
  days: 0,
};
export const defaultDesk: Desk = {
  collections: [],
  pins: [],
  opened: [],
  gallery: false,
  collapsed: false,
  hideRecent: false,
};

export function readCriteria(value: Partial<Criteria>): Criteria {
  const section = value.section;
  return {
    section:
      typeof section === "string" &&
      (/^(all|pinned|recent|shared|trash)$/.test(section) ||
        section.startsWith("collection:"))
        ? section
        : "all",
    ownership:
      value.ownership === "mine" || value.ownership === "shared"
        ? value.ownership
        : "any",
    storage:
      value.storage === "device" ||
      value.storage === "server" ||
      value.storage === "remote" ||
      value.storage === "attention"
        ? value.storage
        : "any",
    days:
      value.days === 7 || value.days === 30 || value.days === 90
        ? value.days
        : 0,
  };
}

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string"))]
    : [];
}
export function readDesk(value: string | null): Desk {
  try {
    const data = JSON.parse(value ?? "null");
    if (!data) return defaultDesk;
    const collections: Collection[] = [];
    if (Array.isArray(data.collections))
      for (const item of data.collections) {
        if (
          typeof item?.name !== "string" ||
          !item.name.trim() ||
          collections.some((c) => c.name === item.name)
        )
          continue;
        collections.push({ name: item.name, ids: ids(item.ids) });
      }
    return {
      collections,
      pins: ids(data.pins),
      opened: ids(data.opened).slice(0, 30),
      gallery: data.gallery === true,
      collapsed: data.collapsed === true,
      hideRecent: data.hideRecent === true,
    };
  } catch {
    return defaultDesk;
  }
}

export function assignCollection(
  collections: Collection[],
  raw: string,
  projects: string[],
  remove = false,
) {
  const name =
    collections.find(
      (c) => projectSearchKey(c.name) === projectSearchKey(raw.trim()),
    )?.name ?? raw.trim();
  if (!name || name.length > 60)
    throw Error("Enter a collection name of 1 to 60 characters.");
  if (!collections.some((c) => c.name === name))
    return remove
      ? collections
      : [...collections, { name, ids: ids(projects) }];
  return collections.map((c) =>
    c.name !== name
      ? c
      : {
          name,
          ids: remove
            ? c.ids.filter((id) => !projects.includes(id))
            : ids([...c.ids, ...projects]),
        },
  );
}

/** Drop a permanently deleted project from pins, collections and recents. */
export function forgetProject(desk: Desk, id: string): Desk {
  const keep = (list: string[]) => list.filter((item) => item !== id);
  return {
    ...desk,
    pins: keep(desk.pins),
    opened: keep(desk.opened),
    collections: desk.collections.map((c) => ({ ...c, ids: keep(c.ids) })),
  };
}

export function isShared(p: Project, userId: string) {
  return p.ownerId !== userId || !!p.ownerGroupId;
}
export function belongs(
  p: Project,
  criteria: Criteria,
  desk: Desk,
  userId: string,
  state: string,
  now: number,
) {
  const { section, storage, ownership, days } = criteria;
  if (section === "trash" && !p.archived) return false;
  if (section === "pinned" && !desk.pins.includes(p.id)) return false;
  if (section === "recent" && !desk.opened.includes(p.id)) return false;
  if (
    section.startsWith("collection:") &&
    !desk.collections
      .find((c) => section === "collection:" + c.name)
      ?.ids.includes(p.id)
  )
    return false;
  const shared = isShared(p, userId);
  if ((section === "shared" || ownership === "shared") && !shared) return false;
  if (ownership === "mine" && shared) return false;
  if (days && now - (p.updatedAt ?? p.createdAt ?? 0) > days * 86400000)
    return false;
  if (storage === "remote") return false;
  if (storage === "attention")
    return state === "assets" || state === "unconfirmed";
  if (storage === "server") return state === "server";
  return storage === "any" || state === "local";
}

// Remote-only rows expose a title. Do not fetch contents to infer tags or dates.
export function matchRemote(
  name: string,
  criteria: Criteria,
  query: string,
  tag: string | null,
) {
  return (
    criteria.section === "all" &&
    !tag &&
    !criteria.days &&
    criteria.ownership !== "shared" &&
    (criteria.storage === "any" || criteria.storage === "remote") &&
    projectSearchKey(name).includes(projectSearchKey(query.trim()))
  );
}

export function rangeSelection(
  rows: Project[],
  anchor: string | null,
  id: string,
  checked: boolean,
  selection: Set<string>,
) {
  const result = new Set(selection);
  const a = rows.findIndex((p) => p.id === anchor),
    b = rows.findIndex((p) => p.id === id);
  if (b < 0) return result;
  const start = a < 0 ? b : a;
  for (const p of rows.slice(Math.min(start, b), Math.max(start, b) + 1)) {
    if (checked) result.add(p.id);
    else result.delete(p.id);
  }
  return result;
}

export function deskKey(scope: string | null) {
  return "galley.desk.v1." + encodeURIComponent(scope ?? "unavailable");
}

export function recordVisit(scope: string | null, id: string) {
  if (!scope) return;
  try {
    const key = deskKey(scope);
    const desk = readDesk(localStorage.getItem(key));
    const opened = [
      id,
      ...desk.opened.filter((current) => current !== id),
    ].slice(0, 30);
    localStorage.setItem(key, JSON.stringify({ ...desk, opened }));
  } catch {
    /* Visit tracking is optional. */
  }
}
