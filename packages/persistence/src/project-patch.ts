import type { Project, ProjectPatch } from "@galley/shared";

/**
 * Apply a `ProjectPatch` to a project, copying only the patch's DEFINED keys
 * (so an absent/`undefined` key never overwrites a stored value, and the result
 * has no `key: undefined` slots under exactOptionalPropertyTypes). Pure — the
 * single merge rule shared by every `ProjectStore` adapter.
 */
export function applyProjectPatch(
  project: Project,
  patch: ProjectPatch,
): Project {
  const next: Project = { ...project };
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.tags !== undefined) next.tags = patch.tags;
  if (patch.tagAction) {
    const { kind, tag } = patch.tagAction;
    const tags = next.tags ?? [];
    next.tags =
      kind === "add"
        ? [...new Set([...tags, tag])]
        : tags.filter((value) => value !== tag);
  }
  if (patch.archived !== undefined) next.archived = patch.archived;
  if (patch.createdAt !== undefined) next.createdAt = patch.createdAt;
  if (patch.updatedAt !== undefined) next.updatedAt = patch.updatedAt;
  if (patch.lastOpenedAt !== undefined) next.lastOpenedAt = patch.lastOpenedAt;
  if (patch.ownerGroupId !== undefined) next.ownerGroupId = patch.ownerGroupId;
  return next;
}
