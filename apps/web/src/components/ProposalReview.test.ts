import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type { ProjectInput, RenderResult } from "@galley/shared";

const hooks = vi.hoisted(() => ({
  cursor: 0,
  slots: [] as unknown[],
  effects: [] as (() => void | (() => void))[],
  cleanups: [] as (() => void)[],
  init: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (compute: () => unknown) => compute(),
  useRef: (initial: unknown) => {
    const index = hooks.cursor++;
    return (hooks.slots[index] ??= { current: initial });
  },
  useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = initial;
    return [
      hooks.slots[index],
      (value: unknown) => {
        hooks.slots[index] =
          typeof value === "function" ? value(hooks.slots[index]) : value;
      },
    ];
  },
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.slots[index] as unknown[] | undefined;
    if (!previous || deps.some((dep, n) => dep !== previous[n])) {
      hooks.slots[index] = deps;
      hooks.effects.push(effect);
    }
  },
}));
vi.mock("../compiler-assets.js", () => ({ initCompiler: hooks.init }));
vi.mock("./Preview.js", () => ({ Preview: () => null }));
import { ProposalReview } from "./ProposalReview.js";
import { DiffReview } from "./DiffReview.js";

type Props = Parameters<typeof ProposalReview>[0];
type DiffProps = Parameters<typeof DiffReview>[0];
const current: ProjectInput = {
  kind: "project",
  main: "main.typ",
  files: [{ path: "main.typ", text: "Current" }],
};
const proposed: ProjectInput = {
  ...current,
  files: [{ path: "main.typ", text: "Proposed" }],
};
const rendered: RenderResult = {
  ok: true,
  diagnostics: [],
  pages: [{ index: 0, widthPt: 595, heightPt: 842, svg: "<svg/>" }],
  pageCount: 7,
  durationMs: 1,
};

function props(overrides: Partial<Props> = {}): Props {
  return {
    currentInput: current,
    proposedInput: proposed,
    base: "Current",
    next: "Proposed",
    filePath: "main.typ",
    request: "Improve it",
    outcome: "compiled_clean",
    stale: false,
    conflict: null,
    onRefresh: vi.fn(),
    onAccept: vi.fn(),
    onReject: vi.fn(),
    onRefine: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}
function findDiff(node: ReactNode): ReactElement<DiffProps> | undefined {
  if (!node || typeof node !== "object") return undefined;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === DiffReview) return element as ReactElement<DiffProps>;
  for (const child of [element.props?.children].flat(Infinity) as ReactNode[]) {
    const found = findDiff(child);
    if (found) return found;
  }
  return undefined;
}
function render(input: Props) {
  hooks.cursor = 0;
  const result = ProposalReview(input);
  for (const effect of hooks.effects.splice(0)) {
    const cleanup = effect();
    if (cleanup) hooks.cleanups.push(cleanup);
  }
  return { root: result, diff: findDiff(result)!.props };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  hooks.cursor = 0;
  hooks.slots = [];
  hooks.effects = [];
  hooks.cleanups = [];
  vi.clearAllMocks();
});

describe("ProposalReview frozen preview lifetime", () => {
  it("uses one explicitly local worker and waits for both exact inputs", async () => {
    const first = deferred<RenderResult>();
    const second = deferred<RenderResult>();
    const compiler = {
      render: vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
      dispose: vi.fn(),
    };
    hooks.init.mockResolvedValue(compiler);
    const input = props();
    expect(render(input).diff.acceptDisabled).toBe(true);
    await settle();
    expect(hooks.init).toHaveBeenCalledExactlyOnceWith("local");
    expect(compiler.render.mock.calls).toEqual([[current]]);
    first.resolve(rendered);
    await settle();
    expect(compiler.render.mock.calls).toEqual([[current], [proposed]]);
    expect(render(input).diff.acceptDisabled).toBe(true);
    second.resolve(rendered);
    await settle();
    const ready = render(input);
    expect(ready.diff.acceptDisabled).toBe(false);
    expect(ready.root.props["data-ready"]).toBe(true);
    for (const cleanup of hooks.cleanups) cleanup();
    expect(compiler.dispose).toHaveBeenCalledOnce();
  });

  it("disposes a worker that initializes after close without starting renders", async () => {
    const initialization = deferred<{
      render: ReturnType<typeof vi.fn>;
      dispose: ReturnType<typeof vi.fn>;
    }>();
    hooks.init.mockReturnValue(initialization.promise);
    render(props());
    for (const cleanup of hooks.cleanups) cleanup();
    const compiler = { render: vi.fn(), dispose: vi.fn() };
    initialization.resolve(compiler);
    await settle();
    expect(compiler.dispose).toHaveBeenCalledOnce();
    expect(compiler.render).not.toHaveBeenCalled();
  });

  it("drops a late render after disposal and never queues the second input", async () => {
    const first = deferred<RenderResult>();
    const compiler = { render: vi.fn(() => first.promise), dispose: vi.fn() };
    hooks.init.mockResolvedValue(compiler);
    render(props());
    await settle();
    for (const cleanup of hooks.cleanups) cleanup();
    const slotsAfterClose = [...hooks.slots];
    first.resolve(rendered);
    await settle();
    expect(hooks.slots).toEqual(slotsAfterClose);
    expect(compiler.render).toHaveBeenCalledOnce();
  });

  it("preserves source-only acceptance after local render failure without a fallback", async () => {
    const compiler = {
      render: vi
        .fn()
        .mockRejectedValue(new Error("Package unavailable locally")),
      dispose: vi.fn(),
    };
    hooks.init.mockResolvedValue(compiler);
    const input = props();
    render(input);
    await settle();
    const ready = render(input);
    expect(ready.diff.acceptDisabled).toBe(false);
    expect(ready.diff.actionNote).toContain("source changes only");
    expect(hooks.init).toHaveBeenCalledExactlyOnceWith("local");
  });

  it.each([
    { stale: true },
    { conflict: "No unique match" },
    { currentInput: null, proposedInput: null, conflict: "Invalid project" },
  ])(
    "blocks acceptance while retaining review and refine for %j",
    async (override) => {
      hooks.init.mockResolvedValue({
        render: vi.fn().mockResolvedValue(rendered),
        dispose: vi.fn(),
      });
      const input = props(override);
      render(input);
      await settle();
      const result = render(input);
      expect(result.diff.acceptDisabled).toBe(true);
      expect(result.diff.onReject).toBe(input.onReject);
      expect(result.diff.onRefine).toBe(input.onRefine);
      expect(result.diff.base).toBe("Current");
      expect(result.diff.next).toBe("Proposed");
    },
  );
});
