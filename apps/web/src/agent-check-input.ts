import type { CompileInput, ProjectInput } from "@galley/shared";

/** Substitute scratch text while retaining the exact dependency and asset snapshot. */
export function substituteAgentScratch(
  input: CompileInput,
  path: string,
  scratch: string,
): CompileInput {
  if (typeof input === "string") return scratch;
  return {
    ...input,
    files: input.files.map((file) =>
      file.path === path ? { ...file, text: scratch } : file,
    ),
  };
}

/** Snapshot mutable buffers too: a run must never observe later asset edits. */
export function snapshotAgentInput(input: ProjectInput): ProjectInput {
  return {
    ...input,
    files: input.files.map((file) => ({ ...file })),
    ...(input.binaryFiles
      ? {
          binaryFiles: input.binaryFiles.map((file) => ({
            ...file,
            bytes: file.bytes.slice(),
          })),
        }
      : {}),
  };
}
