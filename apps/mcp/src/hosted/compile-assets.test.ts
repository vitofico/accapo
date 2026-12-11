import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { CollabProject } from "@galley/collab";
import {
  resolveHostedCompileInput,
  MAX_HOSTED_COMPILE_ASSET_BYTES,
} from "./compile-assets.js";
const author = { kind: "human", userId: "owner" } as const;
function illustrated(bytes = new Uint8Array([137, 80, 78, 71])) {
  const project = new CollabProject();
  project.seedIfPristine(
    [{ path: "/main.typ", text: '#image("/figure.png")' }],
    "/main.typ",
    author,
  );
  project.createBinary(
    "/figure.png",
    {
      type: "binary",
      hash: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      mime: "image/png",
    },
    author,
  );
  return { project, bytes };
}
describe("hosted compile asset resolution", () => {
  it("includes only authorized project pointers and leaves live state unchanged", async () => {
    const { project, bytes } = illustrated();
    const before = project.encodeState();
    const rooms: string[] = [];
    try {
      const result = await resolveHostedCompileInput(
        project,
        "registered-room",
        async (room) => {
          rooms.push(room);
          return bytes;
        },
      );
      expect(result.ok).toBe(true);
      if (result.ok)
        expect(result.input.binaryFiles).toEqual([
          { path: "/figure.png", bytes },
        ]);
      expect(rooms).toEqual(["registered-room"]);
      expect(project.encodeState()).toEqual(before);
      const missing = await resolveHostedCompileInput(
        project,
        "registered-room",
        async () => undefined,
      );
      expect(missing).toMatchObject({
        ok: false,
        status: "incomplete_inputs",
        missing: [{ path: "/figure.png" }],
      });
      const corrupt = await resolveHostedCompileInput(
        project,
        "registered-room",
        async () => new Uint8Array([1, 2, 3, 4]),
      );
      expect(corrupt.ok).toBe(false);
    } finally {
      project.destroy();
    }
  });
  it("refuses an oversized declared asset before retrieving any bytes", async () => {
    const { project } = illustrated();
    let reads = 0;
    try {
      project.createBinary(
        "/huge.png",
        {
          type: "binary",
          hash: "a".repeat(64),
          size: MAX_HOSTED_COMPILE_ASSET_BYTES + 1,
          mime: "image/png",
        },
        author,
      );
      expect(
        (
          await resolveHostedCompileInput(
            project,
            "registered-room",
            async () => {
              reads++;
              return undefined;
            },
          )
        ).ok,
      ).toBe(false);
      expect(reads).toBe(0);
    } finally {
      project.destroy();
    }
  });
});
