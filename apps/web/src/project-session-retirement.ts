/** Page-lifetime sessions survive routing; explicit permanent deletion retires them. */
const handles = new Map<string, Set<() => void | Promise<void>>>();
export function registerProjectRetirement(
  projectId: string,
  close: () => void | Promise<void>,
): void {
  const existing = handles.get(projectId) ?? new Set();
  existing.add(close);
  handles.set(projectId, existing);
}
export async function retireProjectSessions(projectId: string): Promise<void> {
  const existing = handles.get(projectId);
  handles.delete(projectId);
  await Promise.all([...(existing ?? [])].map((close) => close()));
}
