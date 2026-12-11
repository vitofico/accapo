import { describe, expect, it, vi } from "vitest";
import type { Compiler } from "@galley/compiler";
import { createAgentCheckCompiler } from "./agent-compiler.js";

const checkResult = { ok: true, diagnostics: [], pageCount: 1, durationMs: 1 };
function fake() {
  return {
    check: vi.fn(async () => checkResult),
    cancel: vi.fn(),
    dispose: vi.fn(),
  } as unknown as Compiler;
}
const packaged = '#import "@preview/cetz:0.3.0"';

describe("scratch compile policy", () => {
  it("keeps local projects local and routes auto packages only to the configured server", async () => {
    const local = fake(),
      remote = fake();
    const deps = {
      inputs: () => ({ envUrl: "https://compile.example/compile" }),
      local: async () => local,
      legacy: async () => local,
      remote: () => remote,
    };
    await createAgentCheckCompiler("local", () => {}, deps).check(packaged);
    expect(local.check).toHaveBeenCalledOnce();
    expect(remote.check).not.toHaveBeenCalled();
    const notice = vi.fn();
    await createAgentCheckCompiler("auto", notice, deps).check(packaged);
    expect(remote.check).toHaveBeenCalledWith(packaged);
    expect(notice).toHaveBeenCalled();
  });

  it("reports unavailable packages without inventing a server", async () => {
    const local = fake();
    const remote = vi.fn(() => null);
    const compiler = createAgentCheckCompiler("auto", () => {}, {
      inputs: () => ({}),
      local: async () => local,
      legacy: async () => local,
      remote,
    });
    expect((await compiler.check(packaged)).ok).toBe(false);
    expect(remote).not.toHaveBeenCalled();
    expect(local.check).not.toHaveBeenCalled();
  });

  it("cancels only the run-owned compiler and suppresses late initialization", async () => {
    const local = fake();
    let resolve!: (compiler: Compiler) => void;
    const pending = new Promise<Compiler>((done) => {
      resolve = done;
    });
    const compiler = createAgentCheckCompiler("local", () => {}, {
      inputs: () => ({}),
      local: () => pending,
      legacy: () => pending,
      remote: () => null,
    });
    const check = compiler.check("text");
    compiler.cancel();
    resolve(local);
    await expect(check).rejects.toThrow("cancelled");
    expect(local.check).not.toHaveBeenCalled();
    expect(local.cancel).toHaveBeenCalled();
  });
});

it("uses the same visible auto fallback for a failed local initialization", async () => {
  const remote = fake(),
    notice = vi.fn();
  const compiler = createAgentCheckCompiler("auto", notice, {
    inputs: () => ({ envUrl: "https://compile.example/compile" }),
    local: async () => {
      throw new Error("worker init failed");
    },
    legacy: async () => fake(),
    remote: () => remote,
  });
  await compiler.prepare("text");
  await compiler.check("text");
  expect(remote.check).toHaveBeenCalledWith("text");
  expect(notice).toHaveBeenCalledWith(
    "Local compiler failed; using the server compiler.",
  );
  compiler.dispose();
  expect(remote.dispose).toHaveBeenCalledOnce();
});
