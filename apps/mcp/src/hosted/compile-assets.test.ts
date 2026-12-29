import { describe, expect, it, vi } from "vitest";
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
  it("names only the asset the server never sends, reading two at a time and each content once", async () => {
    // Same limits, forty times faster.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const fast = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => timeout(ms / 40));
    const project = new CollabProject();
    const contents = new Map<string, Uint8Array>();
    try {
      project.seedIfPristine(
        [{ path: "/main.typ", text: "x" }],
        "/main.typ",
        author,
      );
      for (const [path, byte] of [
        ["/0.png", 0],
        ["/1.png", 1],
        ["/2.png", 2],
        ["/3.png", 3],
        ["/copy.png", 3],
      ] as const) {
        const bytes = new Uint8Array([byte]);
        const hash = createHash("sha256").update(bytes).digest("hex");
        contents.set(hash, bytes);
        project.createBinary(
          path,
          { type: "binary", hash, size: 1, mime: "image/png" },
          author,
        );
      }
      let silent = createHash("sha256")
        .update(new Uint8Array([0]))
        .digest("hex");
      let active = 0,
        most = 0,
        reads = 0;
      const read = () =>
        resolveHostedCompileInput(
          project,
          "room",
          async (_room, file, signal) => {
            reads++;
            most = Math.max(most, ++active);
            try {
              return await new Promise<Uint8Array>((resolve, reject) => {
                signal.addEventListener(
                  "abort",
                  () => reject(new Error("aborted")),
                  { once: true },
                );
                if (file.hash !== silent)
                  setTimeout(() => resolve(contents.get(file.hash)!), 5);
              });
            } finally {
              active--;
            }
          },
        );
      expect(await read()).toEqual({
        ok: false,
        status: "incomplete_inputs",
        missing: [
          { path: "/0.png", reason: "Asset not received from the server" },
        ],
      });
      expect([most, reads]).toEqual([2, 4]);
      silent = "";
      const complete = await read();
      expect(
        complete.ok &&
          complete.input.binaryFiles?.map((f) => [f.path, f.bytes[0]]),
      ).toEqual(
        project
          .snapshot()
          .binaryFiles?.map((f) => [f.path, contents.get(f.hash)![0]]),
      );
    } finally {
      fast.mockRestore();
      project.destroy();
    }
  });
});
