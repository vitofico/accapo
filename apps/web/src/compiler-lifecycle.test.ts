/** Deferred worker ownership tests against the real hook/component, without WASM or a DOM. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckResult, RenderResult } from "@galley/shared";
import type { Compiler } from "@galley/compiler";
import type {
  AgentRunResult,
  FigureResult,
  LanguageModelClient,
} from "@galley/agent";
import type { FigurePanelProps } from "./components/FigurePanel.js";
import type { VerifyCompiler } from "./components/figure-verify.js";

// A small hook runner preserves refs/state across renders and executes effect
// cleanup on dependency changes/unmount. No production lifecycle is duplicated.
const hooks = vi.hoisted(() => {
  const slots: unknown[] = [];
  const effects: {
    deps: readonly unknown[] | undefined;
    cleanup: (() => void) | undefined;
  }[] = [];
  let slot = 0,
    effect = 0;
  let pending: (() => void)[] = [];
  return {
    useRef<T>(value: T): { current: T } {
      const index = slot++;
      if (!(index in slots)) slots[index] = { current: value };
      return slots[index] as { current: T };
    },
    useState<T>(
      initial: T | (() => T),
    ): [T, (value: T | ((prior: T) => T)) => void] {
      const index = slot++;
      if (!(index in slots))
        slots[index] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      return [
        slots[index] as T,
        (value) => {
          slots[index] =
            typeof value === "function"
              ? (value as (prior: T) => T)(slots[index] as T)
              : value;
        },
      ];
    },
    useEffect(setup: () => void | (() => void), deps?: readonly unknown[]) {
      const index = effect++,
        previous = effects[index];
      if (
        !previous ||
        !deps ||
        deps.some((value, i) => !Object.is(previous.deps?.[i], value))
      ) {
        pending.push(() => {
          previous?.cleanup?.();
          effects[index] = { deps, cleanup: setup() || undefined };
        });
      }
    },
    render<T>(component: () => T): T {
      slot = 0;
      effect = 0;
      const output = component();
      const commit = pending;
      pending = [];
      for (const run of commit) run();
      return output;
    },
    unmount() {
      for (const entry of effects) entry?.cleanup?.();
      effects.length = 0;
    },
    reset() {
      slots.length = 0;
      effects.length = 0;
      pending = [];
      slot = 0;
      effect = 0;
    },
  };
});
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: hooks.useRef,
  useState: hooks.useState,
  useEffect: hooks.useEffect,
  useCallback: <T>(callback: T) => callback,
  useMemo: <T>(factory: () => T) => factory(),
}));
vi.mock("./compiler-assets.js", () => ({
  compileErrorText: (error: unknown) =>
    error instanceof Error ? error.message : null,
  initCompiler: vi.fn(),
  readServerUrlInputs: vi.fn(() => ({})),
  createServerCompiler: vi.fn(() => null),
}));
vi.mock("@galley/agent", () => ({
  runAgent: vi.fn(),
  figureToTypst: vi.fn(),
  figureFromSketch: vi.fn(),
  cetzScaffold: () => "cetz scaffold",
}));
vi.mock("./components/DiffReview.js", () => ({ DiffReview: "diff-review" }));
vi.mock("./components/figure-vision-tools.js", () => ({
  FigureVisionTools: "vision-tools",
}));
import {
  createServerCompiler,
  initCompiler,
  readServerUrlInputs,
} from "./compiler-assets.js";
import { useCompiler } from "./useCompiler.js";
import type { CompileMode } from "./components/compiler-mode.js";
import { runAgent, figureFromSketch, figureToTypst } from "@galley/agent";
import { useAgent } from "./useAgent.js";
import { FigurePanel } from "./components/FigurePanel.js";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function worker() {
  return {
    dispose: vi.fn(),
    cancel: vi.fn(),
    check: vi.fn(
      async (): Promise<CheckResult> => ({
        ok: true,
        diagnostics: [],
        pageCount: 1,
        durationMs: 0,
      }),
    ),
  };
}
const model = {} as LanguageModelClient;
const agentResult: AgentRunResult = {
  outcome: "compiled_clean",
  finalSource: "new",
  blocks: [],
  check: null,
};
const figureResult: FigureResult = {
  typst: "cetz new",
  ok: true,
  attempts: 1,
  diagnostics: [],
};
const init = vi.mocked(initCompiler);
const agent = vi.mocked(runAgent);
const figure = vi.mocked(figureToTypst);
async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

beforeEach(() => {
  hooks.reset();
  vi.resetAllMocks();
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  agent.mockImplementation(async function* () {
    return agentResult;
  });
  figure.mockResolvedValue(figureResult);
});
afterEach(() => {
  hooks.unmount();
  vi.unstubAllGlobals();
});

describe("preview scheduling", () => {
  const preview = (source: string, mode?: CompileMode) =>
    hooks.render(() => useCompiler(source, mode ? { mode } : undefined));

  function compiler() {
    return {
      ...worker(),
      export: vi.fn<Compiler["export"]>(),
      render: vi.fn<Compiler["render"]>().mockResolvedValue({
        ok: true,
        diagnostics: [],
        durationMs: 1,
        pages: [{ index: 0, svg: "<svg/>", widthPt: 1, heightPt: 1 }],
      }),
    };
  }

  async function start(source: string, mode?: CompileMode) {
    const client = compiler();
    init.mockResolvedValue(client);
    preview(source, mode);
    await settle();
    preview(source, mode);
    return client;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(readServerUrlInputs).mockReturnValue({
      envUrl: "https://example.test",
    });
  });
  afterEach(() => vi.useRealTimers());

  it("starts immediately, responds to an isolated edit and coalesces a typing burst", async () => {
    const local = await start("first");
    await vi.advanceTimersByTimeAsync(0);
    expect(preview("first").renderFresh).toBe(true);
    preview("a");
    await vi.advanceTimersByTimeAsync(39);
    expect(local.render).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(preview("a").renderFresh).toBe(true);

    // The first proof settled before the next keystroke. A cadence of
    // 100 ms should still trigger the longer trailing delay.
    await vi.advanceTimersByTimeAsync(60);
    for (const edit of ["ab", "abc", "abcd"]) {
      preview(edit);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(local.render).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(35);
    expect(local.render.mock.calls.map(([source]) => source)).toEqual([
      "first",
      "a",
      "abcd",
    ]);
    preview("last");
    hooks.unmount();
    await vi.advanceTimersByTimeAsync(500);
    expect(local.render).toHaveBeenCalledTimes(3);
  });

  it("backs off on a slow proof and ignores its stale failure and timer", async () => {
    const stale = deferred<RenderResult>();
    const current = deferred<RenderResult>();
    const local = await start("old", "auto");
    local.render
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(current.promise);
    await vi.advanceTimersByTimeAsync(200);
    preview("new", "auto");
    await vi.advanceTimersByTimeAsync(134);
    expect(local.render).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(local.render).toHaveBeenCalledTimes(2);
    stale.reject(new Error("superseded"));
    await vi.advanceTimersByTimeAsync(400);
    expect(preview("new", "auto").busy).toBe(true);
    expect(createServerCompiler).not.toHaveBeenCalled();
    current.resolve({ ok: false, diagnostics: [], durationMs: 401, pages: [] });
    await settle();
    expect(preview("new", "auto").busy).toBe(false);
  });

  it("reports a compiler that did not start and starts it again on request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    init.mockRejectedValueOnce(new Error("blocked download"));
    expect(preview("text", "local").initFailed).toBe(false);
    await settle();
    const failed = preview("text", "local");
    expect([failed.ready, failed.initFailed]).toEqual([false, true]);

    const local = compiler();
    init.mockResolvedValue(local);
    failed.retryInit();
    preview("text", "local");
    // The new attempt is running: the failure no longer shows.
    expect(preview("text", "local").initFailed).toBe(false);
    await settle();
    expect(preview("text", "local").ready).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(local.render).toHaveBeenCalledOnce();
  });

  it("does not report a failed start that the server compiler replaced", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    init.mockRejectedValueOnce(new Error("blocked download"));
    vi.mocked(createServerCompiler).mockReturnValue(compiler());
    preview("text", "auto");
    await settle();
    const replaced = preview("text", "auto");
    expect([replaced.ready, replaced.initFailed, replaced.fallbackActive]).toEqual([true, false, true]);
  });

  it.each(["server", "package", "legacy", "fallback"])(
    "keeps the remote debounce on the %s route",
    async (route) => {
      const remote = compiler();
      vi.mocked(createServerCompiler).mockReturnValue(remote);
      if (route === "legacy")
        vi.mocked(readServerUrlInputs).mockReturnValue({
          serverCompileFlag: true,
        });
      const mode =
        route === "legacy" ? undefined : route === "server" ? "server" : "auto";
      const source =
        route === "package" ? '#import "@preview/foo:1.0.0"' : "initial";
      const main = await start(source, mode);
      if (route === "fallback") {
        main.render.mockRejectedValueOnce(new Error("local failure"));
        await vi.advanceTimersByTimeAsync(0);
        expect(remote.render).toHaveBeenCalledOnce();
        preview("changed", mode);
        expect(remote.cancel).toHaveBeenCalled();
        remote.render.mockClear();
      }
      const target =
        route === "package" || route === "fallback" ? remote : main;
      await vi.advanceTimersByTimeAsync(249);
      expect(target.render).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(target.render).toHaveBeenCalledOnce();
    },
  );
});

describe("agent scratch compiler ownership", () => {
  it("disposes initialization that finishes after unmount and never starts the agent", async () => {
    const pending = deferred<Compiler>(),
      compiler = worker();
    init.mockReturnValue(pending.promise);
    const hook = hooks.render(useAgent);
    const running = hook.run("request", "source", model);
    hooks.unmount();
    pending.resolve(compiler as unknown as Compiler);
    await running;
    expect(compiler.dispose).toHaveBeenCalledOnce();
    expect(agent).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "Stop/rerun disposes both workers exactly once (stale init resolves first: %s)",
    async (staleFirst) => {
      const first = deferred<Compiler>(),
        second = deferred<Compiler>();
      const stale = worker(),
        current = worker();
      init
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const hook = hooks.render(useAgent);
      const oldRun = hook.run("old", "source", model);
      hook.cancel();
      const newRun = hook.run("new", "source", model);
      if (staleFirst) {
        first.resolve(stale as unknown as Compiler);
        await oldRun;
        second.resolve(current as unknown as Compiler);
      } else {
        second.resolve(current as unknown as Compiler);
        await newRun;
        first.resolve(stale as unknown as Compiler);
      }
      await Promise.all([oldRun, newRun]);
      expect(agent).toHaveBeenCalledOnce();
      expect(agent.mock.calls[0]![0].userRequest).toBe("new");
      await agent.mock.calls[0]![0].compiler.check("proof");
      expect(current.check).toHaveBeenCalledWith("proof");
      expect(stale.check).not.toHaveBeenCalled();
      expect(hooks.render(useAgent).result).toBe(agentResult);
      expect(stale.dispose).toHaveBeenCalledOnce();
      expect(current.dispose).not.toHaveBeenCalled();
      hooks.unmount();
      expect(current.dispose).toHaveBeenCalledOnce();
    },
  );

  it("retries failed initialization and disposes each run-owned compiler", async () => {
    const compiler = worker(), nextCompiler = worker();
    init
      .mockRejectedValueOnce(new Error("init failed"))
      .mockResolvedValueOnce(compiler as unknown as Compiler)
      .mockResolvedValueOnce(nextCompiler as unknown as Compiler);
    const hook = hooks.render(useAgent);
    await hook.run("first", "source", model);
    expect(hooks.render(useAgent).error).toBe("init failed");
    await hook.run("retry", "source", model);
    await hook.run("reuse", "source", model);
    expect(init).toHaveBeenCalledTimes(3);
    expect(agent).toHaveBeenCalledTimes(2);
    hooks.unmount();
    expect(compiler.dispose).toHaveBeenCalledOnce();
    expect(nextCompiler.dispose).toHaveBeenCalledOnce();
  });
});

interface ElementLike {
  props: {
    children?: unknown;
    "data-testid"?: string;
    onClick?: () => void;
    onChange?: (event: { target: { value: string } }) => void;
  };
}
function find(node: unknown, id: string): ElementLike | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, id);
      if (hit) return hit;
    }
  } else if (node && typeof node === "object" && "props" in node) {
    const element = node as ElementLike;
    if (element.props["data-testid"] === id) return element;
    return find(element.props.children, id);
  }
  return undefined;
}
function panel(overrides: Partial<FigurePanelProps> = {}) {
  let props: FigurePanelProps = {
    open: true,
    onClose: vi.fn(),
    model,
    currentSource: "",
    onInsert: () => true,
    ...overrides,
  };
  let tree: unknown;
  const render = (changes: Partial<FigurePanelProps> = {}) => {
    props = { ...props, ...changes };
    tree = hooks.render(() => FigurePanel(props));
  };
  render();
  find(tree, "figure-description")!.props.onChange!({
    target: { value: "diagram" },
  });
  render();
  return {
    render,
    click(id: string) {
      find(tree, id)!.props.onClick!();
    },
    get(id: string) {
      return find(tree, id);
    },
  };
}

/** The review of the generated figure; its component is a stub here. */
function review(node: unknown): { onAccept: () => void } | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = review(child);
      if (hit) return hit;
    }
  } else if (node && typeof node === "object" && "props" in node) {
    const { props } = node as { props: { children?: unknown; onAccept?: () => void } };
    return props.onAccept ? { onAccept: props.onAccept } : review(props.children);
  }
  return undefined;
}

describe("figure draft", () => {
  it.each([
    ["stays when the panel is closed without inserting", undefined, true],
    ["stays when it could not be inserted", false, true],
    ["is gone after it was inserted", true, false],
  ])("%s", async (_, inserted, kept) => {
    init.mockResolvedValue(worker() as unknown as Compiler);
    const onClose = vi.fn();
    const view = panel({ onClose, onInsert: () => inserted === true });
    view.click("figure-generate");
    await settle();
    view.render();
    if (inserted !== undefined) review(view.get("figure-panel"))!.onAccept();
    expect(onClose).toHaveBeenCalledTimes(inserted ? 1 : 0);
    view.render({ open: false });
    view.render({ open: true });
    view.render();
    expect(review(view.get("figure-panel")) !== undefined).toBe(kept);
    expect((view.get("figure-description")!.props as { value?: string }).value).toBe(kept ? "diagram" : "");
  });
});

describe("sketch import without a compile server", () => {
  it("drafts for review with the browser compiler, again for the same file, and disposes it", async () => {
    const { FigureVisionTools } = await vi.importActual<
      typeof import("./components/figure-vision-tools.js")
    >("./components/figure-vision-tools.js");
    const local = worker();
    init.mockResolvedValue(local as unknown as Compiler);
    vi.mocked(figureFromSketch).mockImplementation(async ({ compiler }) => {
      await compiler.check("draft");
      return { ...figureResult, ok: false };
    });
    const render = () =>
      hooks.render(() =>
        FigureVisionTools({
          model,
          currentSource: "",
          onInsert: () => true,
          capabilities: { supportsImageInput: true } as never,
        }),
      );
    const target = { files: [new File(["png"], "sketch.png", { type: "image/png" })], value: "sketch.png" };
    for (const round of [1, 2]) {
      find(render(), "figure-vision-sketch-input")!.props.onChange!({ target } as never);
      await vi.waitFor(() =>
        expect(find(render(), "figure-vision-sketch-status")?.props).toMatchObject({ "data-ok": "false" }),
      );
      expect(target.value).toBe("");
      expect(figureFromSketch).toHaveBeenCalledTimes(round);
    }
    expect(local.check).toHaveBeenCalledTimes(2);
    expect(init).toHaveBeenCalledOnce();
    hooks.unmount();
    expect(local.dispose).toHaveBeenCalledOnce();
  });
});

describe("figure compiler ownership", () => {
  it.each(["close", "unmount"])(
    "disposes a late generate compiler after %s without calling the provider",
    async (action) => {
      const pending = deferred<Compiler>(),
        compiler = worker();
      init.mockReturnValue(pending.promise);
      const view = panel();
      view.click("figure-generate");
      if (action === "close") view.render({ open: false });
      else hooks.unmount();
      pending.resolve(compiler as unknown as Compiler);
      await settle();
      expect(compiler.dispose).toHaveBeenCalledOnce();
      expect(figure).not.toHaveBeenCalled();
    },
  );

  it.each(["cancel", "close"])("stops the provider call on %s", async (action) => {
    init.mockResolvedValue(worker() as unknown as Compiler);
    const pending = deferred<FigureResult>();
    figure.mockReturnValueOnce(pending.promise);
    const view = panel();
    view.click("figure-generate");
    await settle();
    view.render();
    const { signal } = figure.mock.calls[0]![1];
    expect(signal!.aborted).toBe(false);
    if (action === "cancel") view.click("figure-cancel");
    else view.render({ open: false });
    expect(signal!.aborted).toBe(true);
    pending.reject(new Error("aborted"));
    await settle();
    if (action === "close") view.render({ open: true });
    view.render();
    expect(view.get("figure-error")).toBeFalsy();
    expect(view.get("figure-generate")!.props.children).toBe("Generate diagram");
  });

  it("a late initialization cannot overwrite the reopened panel's compiler or pending state", async () => {
    const first = deferred<Compiler>(),
      second = deferred<Compiler>();
    const stale = worker(),
      current = worker();
    init.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = panel();
    view.click("figure-generate");
    view.render({ open: false });
    view.render({ open: true });
    view.render(); // commit the open-effect's idle state
    view.click("figure-generate");
    first.resolve(stale as unknown as Compiler);
    await settle();
    view.render();
    expect(view.get("figure-generate")!.props.children).toBe("Generating…");
    second.resolve(current as unknown as Compiler);
    await settle();
    expect(figure).toHaveBeenCalledOnce();
    expect(stale.dispose).toHaveBeenCalledOnce();
    expect(current.dispose).not.toHaveBeenCalled();
    hooks.unmount();
    expect(current.dispose).toHaveBeenCalledOnce();
  });

  it("ignores an old provider result after close/reopen", async () => {
    const oldResult = deferred<FigureResult>();
    init.mockResolvedValue(worker() as unknown as Compiler);
    figure
      .mockReturnValueOnce(oldResult.promise)
      .mockResolvedValueOnce(figureResult);
    const view = panel();
    view.click("figure-generate");
    await settle();
    view.render({ open: false });
    view.render({ open: true });
    view.render();
    view.click("figure-generate");
    await settle();
    oldResult.resolve({
      ...figureResult,
      typst: "old response without cetz",
      ok: false,
    });
    await settle();
    view.render();
    expect(view.get("figure-status")!.props.children).toBe(
      "Compiles cleanly (in 1 round).",
    );
  });

  it.each(["close", "unmount"])(
    "disposes a late verify factory after %s without compiling",
    async (action) => {
      const pending = deferred<VerifyCompiler>(),
        verify = worker(),
        generate = worker();
      init.mockResolvedValue(generate as unknown as Compiler);
      const factory = vi.fn(() => pending.promise);
      const view = panel({ verifyCompilerFactory: factory });
      view.click("figure-generate");
      await settle();
      view.render();
      view.click("figure-verify-run");
      if (action === "close") view.render({ open: false });
      else hooks.unmount();
      pending.resolve(verify);
      await settle();
      expect(verify.dispose).toHaveBeenCalledOnce();
      expect(verify.check).not.toHaveBeenCalled();
      expect(generate.dispose).toHaveBeenCalledOnce();
    },
  );

  it("keeps a reopened verification result when the previous compile completes late", async () => {
    const oldCheck = deferred<Awaited<ReturnType<VerifyCompiler["check"]>>>();
    const stale = worker(),
      current = worker();
    stale.check.mockReturnValueOnce(oldCheck.promise);
    init.mockResolvedValue(worker() as unknown as Compiler);
    const factory = vi
      .fn()
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(current);
    const view = panel({ verifyCompilerFactory: factory });
    view.click("figure-generate");
    await settle();
    view.render();
    view.click("figure-verify-run");
    await settle();
    view.render({ open: false });
    view.render({ open: true });
    view.render();
    view.click("figure-verify-run");
    await settle();
    oldCheck.resolve({
      ok: false,
      diagnostics: [],
      pageCount: null,
      durationMs: 0,
    });
    await settle();
    view.render();
    expect(view.get("figure-verify-result")!.props.children).toContain(
      "Verified",
    );
    expect(stale.dispose).toHaveBeenCalledOnce();
    hooks.unmount();
    expect(current.dispose).toHaveBeenCalledOnce();
  });
});
