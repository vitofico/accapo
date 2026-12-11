import { expect, it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import {
  snapshotAgentInput,
  substituteAgentScratch,
} from "./agent-check-input.js";

it("freezes images/fonts and substitutes only scratch text", () => {
  const input: ProjectInput = {
    kind: "project",
    main: "/main.typ",
    files: [
      { path: "/main.typ", text: "old" },
      { path: "/dep.typ", text: "dependency" },
    ],
    binaryFiles: [
      { path: "/image.png", bytes: new Uint8Array([1, 2]) },
      { path: "/custom.ttf", bytes: new Uint8Array([3, 4]) },
    ],
  };
  const frozen = snapshotAgentInput(input);
  input.binaryFiles![0]!.bytes[0] = 9;
  const scratch = substituteAgentScratch(
    frozen,
    "/main.typ",
    "new",
  ) as ProjectInput;
  expect(scratch.main).toBe(input.main);
  expect(scratch.files.map((file) => file.text)).toEqual(["new", "dependency"]);
  expect(scratch.binaryFiles?.map((file) => [...file.bytes])).toEqual([
    [1, 2],
    [3, 4],
  ]);
});
