import type { Project, ProjectStore } from "@galley/shared";
export type LibraryBulkAction =
  | { kind: "tag"; tag: string }
  | { kind: "archive"; archived: boolean };
export interface BulkProgress {
  completed: number;
  total: number;
  failures: { id: string; error: string }[];
}
/** Work only on the captured explicit selection; report every failure and continue. */
export async function applyLibraryBulkAction(
  store: ProjectStore,
  ids: readonly string[],
  action: LibraryBulkAction,
  report: (progress: BulkProgress) => void = () => {},
): Promise<BulkProgress> {
  const selected = [...new Set(ids)];
  const progress: BulkProgress = {
    completed: 0,
    total: selected.length,
    failures: [],
  };
  for (const id of selected) {
    try {
      if (action.kind === "tag") {
        const project = await store.getProject(id);
        if (!project) throw new Error("Project no longer exists");
        const tag = action.tag.trim();
        if (!tag) throw new Error("Enter a tag");
        await store.updateProject(id, {
          tags: [...new Set([...(project.tags ?? []), tag])],
          updatedAt: Date.now(),
        });
      } else
        await store.updateProject(id, {
          archived: action.archived,
          updatedAt: Date.now(),
        });
    } catch (error) {
      progress.failures.push({
        id,
        error: error instanceof Error ? error.message : "Update failed",
      });
    }
    progress.completed++;
    report({ ...progress, failures: [...progress.failures] });
  }
  return progress;
}
export interface LibrarySavedView {
  name: string;
  query: string;
  tag: string | null;
  showArchived: boolean;
  order: "recent" | "name";
}
export function readLibraryViews(value: string | null): LibrarySavedView[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is LibrarySavedView =>
        !!v &&
        typeof v === "object" &&
        typeof v.name === "string" &&
        typeof v.query === "string" &&
        (v.tag === null || typeof v.tag === "string") &&
        typeof v.showArchived === "boolean" &&
        (v.order === "recent" || v.order === "name"),
    );
  } catch {
    return [];
  }
}
export function selectedLibraryProjects(
  projects: readonly Project[],
  ids: ReadonlySet<string>,
): Project[] {
  return projects.filter((project) => ids.has(project.id));
}
