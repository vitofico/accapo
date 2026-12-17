import { expect, it } from "vitest";
import { CollabProject } from "@galley/collab";
import { autoApply, fileSetChange, type AutoApply } from "./auto-apply.js";

it.each(["drift", "revoked", "ask", "disconnected", "stable"] as const)(
  "rechecks the checkpoint and consent after the audit append (%s)",
  async (event) => {
    const project = new CollabProject();
    const owner = { kind: "human", userId: "owner" } as const;
    project.seedIfPristine(
      [{ path: "/main.typ", text: "ok" }],
      "/main.typ",
      owner,
    );
    let authorized = true;
    let mode: boolean | null = true;
    const states: string[] = [];
    const deps: AutoApply = {
      tokenId: "id",
      serialize: (_, run) => run(),
      stillAuthorized: async () => authorized,
      checkpoints: { save: async () => "checkpoint" },
      activity: {
        read: async () => [],
        append: async (_, entry) => {
          states.push(entry.state);
          if (entry.state !== "started") return;
          if (event === "drift") project.create("/unrelated.typ", "new", owner);
          if (event === "revoked") authorized = false;
          if (event === "ask") mode = false;
          if (event === "disconnected") mode = null;
        },
      },
    };
    const change = fileSetChange("add", [
      {
        kind: "create",
        path: "/added.typ",
        baseText: "",
        proposedText: "ok",
        blocks: [],
      },
    ]);
    const result = await autoApply(
      deps,
      "room",
      project,
      change,
      async () => mode,
    );
    const expected = {
      drift: { kind: "stopped", status: "conflict" },
      revoked: { kind: "stopped", status: "unauthorized" },
      disconnected: { kind: "stopped", status: "disconnected" },
      ask: { kind: "review" },
      stable: { kind: "applied" },
    };
    expect(result).toMatchObject(expected[event]);
    if (result.kind === "applied") await result.finish("applied");
    expect(states).toEqual([
      "started",
      event === "stable"
        ? "applied"
        : event === "drift"
          ? "conflict"
          : "failed",
    ]);
    expect(project.snapshot().files.some((f) => f.path === "/added.typ")).toBe(
      event === "stable",
    );
    project.destroy();
  },
);
