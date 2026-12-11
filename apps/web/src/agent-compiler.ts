/** Run-owned scratch compiler using the same trusted routing policy as preview. */
import type { CheckResult, CompileInput } from "@galley/shared";
import type { Compiler } from "@galley/compiler";
import {
  createServerCompiler,
  initCompiler,
  readServerUrlInputs,
} from "./compiler-assets.js";
import { compileInputImportsPackages } from "./components/compile-input-packages.js";
import {
  FALLBACK_REASON,
  resolvePackageAwareTransport,
  type CompileMode,
  type ServerUrlInputs,
} from "./components/compiler-mode.js";

export interface AgentCheckCompiler {
  prepare(input: CompileInput): Promise<void>;
  check(input: CompileInput): Promise<CheckResult>;
  cancel(): void;
  dispose(): void;
}

export function createAgentCheckCompiler(
  mode?: CompileMode,
  onRoute: (message: string) => void = () => {},
  deps = {
    inputs: readServerUrlInputs,
    local: () => initCompiler("local"),
    legacy: () => initCompiler(),
    remote: (inputs: ServerUrlInputs) => createServerCompiler(inputs),
  },
): AgentCheckCompiler {
  let local: Promise<Compiler> | null = null;
  let localCompiler: Compiler | null = null;
  let remote: Compiler | null = null;
  let disposed = false;
  let generation = 0;
  let fallback = false;
  const disposedWorkers = new WeakSet<Compiler>();
  const disposeWorker = (compiler: Compiler) => {
    if (!disposedWorkers.has(compiler)) {
      disposedWorkers.add(compiler);
      compiler.dispose();
    }
  };
  const cancel = () => {
    generation++;
    if (localCompiler) localCompiler.cancel();
    else void local?.then((compiler) => compiler.cancel()).catch(() => {});
    remote?.cancel();
  };
  return {
    async prepare(input) {
      const current = generation;
      const inputs = deps.inputs();
      const route =
        mode === undefined
          ? null
          : resolvePackageAwareTransport(
              mode,
              inputs,
              compileInputImportsPackages(input),
            );
      if (route?.packagesUnavailable) return;
      if (route?.transport === "remote") {
        remote ??= deps.remote(inputs);
        return;
      }
      local ??= mode === undefined ? deps.legacy() : deps.local();
      try {
        const compiler = await local;
        localCompiler = compiler;
        if (disposed) disposeWorker(compiler);
        if (disposed || generation !== current)
          throw new Error("compile cancelled");
      } catch (error) {
        if (disposed || generation !== current || mode !== "auto") throw error;
        const server = deps.remote(inputs);
        if (!server) throw error;
        remote = server;
        fallback = true;
        onRoute(FALLBACK_REASON);
      }
    },
    async check(input) {
      const current = generation;
      const inputs = deps.inputs();
      const route =
        mode === undefined
          ? null
          : resolvePackageAwareTransport(
              mode,
              inputs,
              compileInputImportsPackages(input),
            );
      if (route?.packagesUnavailable) {
        return {
          ok: false,
          diagnostics: [
            {
              severity: "error",
              message:
                route.downgradeReason ??
                "Packages are unavailable in this compiler mode.",
            },
          ],
          pageCount: null,
          durationMs: 0,
        };
      }
      const getRemote = () => {
        remote ??= deps.remote(inputs);
        if (!remote)
          throw new Error("The configured server compiler is unavailable.");
        return remote;
      };
      const fresh = () => {
        if (disposed || generation !== current)
          throw new Error("compile cancelled");
      };
      if (route?.transport === "remote" || fallback) {
        fresh();
        onRoute(
          route?.downgradeReason ??
            "Checking the scratch on the configured server compiler.",
        );
        return getRemote().check(input);
      }
      try {
        local ??= mode === undefined ? deps.legacy() : deps.local();
        const compiler = await local;
        localCompiler = compiler;
        if (disposed) {
          disposeWorker(compiler);
          fresh();
        }
        fresh();
        return await compiler.check(input);
      } catch (error) {
        fresh();
        if (mode !== "auto" || fallback || !deps.remote) throw error;
        const server = deps.remote(inputs);
        if (!server) throw error;
        remote = server;
        fallback = true;
        onRoute(FALLBACK_REASON);
        return server.check(input);
      }
    },
    cancel,
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      if (localCompiler) disposeWorker(localCompiler);
      else void local?.then(disposeWorker).catch(() => {});
      if (remote) disposeWorker(remote);
    },
  };
}
