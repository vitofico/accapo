/** Shared by draft hydration, imports, server copies and Git projection. */
export const localProjectDbName = (projectId: string): string =>
  `galley-local-project-v1-${projectId}`;
