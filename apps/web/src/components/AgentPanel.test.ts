import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

// A small hook driver exercises the real checkpoint continuation without a DOM
// or WASM worker. Child components remain JSX elements and are not mounted.
const harness = vi.hoisted(() => ({
  cursor: 0,
  slots: [] as unknown[],
  effects: [] as (() => void | (() => void))[],
  cleanups: [] as (() => void)[],
  agent: {
    result: null as null | {
      outcome: string;
      finalSource: string;
      blocks: { search: string; replace: string }[];
    },
    baseSource: "Original",
    events: [] as { type: string; text?: string }[],
    running: false,
    stopped: false,
    error: null as string | null,
    usage: { totalTokens: 0 },
    run: vi.fn(),
    clear: vi.fn(),
    cancel: vi.fn(),
  },
  activeId: "session",
  appendMessage: vi.fn(),
  sessions: [] as import("./agent-sessions.js").AgentSession[],
  create: vi.fn(),
  select: vi.fn(),
  remove: vi.fn(),
  restore: vi.fn(),
  purgeText: vi.fn(),
  // What the host keeps while the panel is replaced for another file.
  host: {
    contextPaths: [] as string[],
    scope: "active" as "active" | "files" | "selection",
    savedDrafts: { current: {} as Record<string, string> },
  },
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useMemo: (make:()=>unknown) => make(),
  useRef: (initial: unknown) => {
    const i = harness.cursor++;
    return (harness.slots[i] ??= { current: initial });
  },
  useState: (initial: unknown) => {
    const i = harness.cursor++;
    if (!(i in harness.slots)) harness.slots[i] = typeof initial === "function" ? initial() : initial;
    return [
      harness.slots[i],
      (next: unknown) => {
        harness.slots[i] =
          typeof next === "function" ? next(harness.slots[i]) : next;
      },
    ];
  },
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const i = harness.cursor++;
    const previous = harness.slots[i] as unknown[] | undefined;
    if (!previous || deps.some((dep, n) => dep !== previous[n])) {
      harness.effects.push(effect);
      harness.slots[i] = deps;
    }
  },
}));
vi.mock("../useAgent.js", () => ({ useAgent: () => harness.agent }));
vi.mock("./useAgentSessions.js", () => ({
  useAgentSessions: () => ({
    activeId: harness.activeId,
    active: { messages: [] },
    sessions: harness.sessions,
    appendMessage: harness.appendMessage,
    create: harness.create,
    select: harness.select,
    remove: harness.remove,
    restore: harness.restore,
    purgeText: harness.purgeText,
  }),
}));
vi.mock("../in-app-audit.js", () => ({ appendInAppAudit: vi.fn() }));
import { AgentPanel, type InAppAutoSeam } from "./AgentPanel.js";
import { AgentComposer } from "./AgentComposer.js";
import { SessionBar } from "./SessionBar.js";
import { makeMessage, makeSession, MAX_SESSIONS } from "./agent-sessions.js";

interface ComposerProps {
  contextPaths: readonly string[];
  onMention: (path: string) => void;
  request: string;
  onRequestChange: (text: string) => void;
  onSend: () => void;
}

/** Child components stay unmounted elements, so a test drives their props. */
function find(node: unknown, match: (element: ReactElement) => boolean): ReactElement | null {
  if (!node || typeof node !== "object") return null;
  const element = node as ReactElement<{ children?: unknown }>;
  if (match(element)) return element;
  for (const child of [element.props?.children].flat(Infinity)) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
}
const composer = (tree: unknown) =>
  find(tree, (element) => element.type === AgentComposer)!.props as ComposerProps;
const proposal = (tree: unknown) =>
  find(tree, (element) => "onRefine" in (element.props ?? {}))?.props as
    | { onRefine: (instruction: string) => boolean }
    | undefined;
const textOf = (tree: unknown, testId: string): string | undefined =>
  find(tree, (element) => (element.props as Record<string, unknown>)?.["data-testid"] === testId)
    ?.props.children;

function autoSeam(overrides: Partial<InAppAutoSeam> = {}): InAppAutoSeam {
  return {
    projectId: "project",
    mode: () => "auto",
    canMutate: true,
    revision: () => "1",
    checkpoint: async () => "checkpoint",
    commit: () => true,
    restore: vi.fn(),
    ...overrides,
  };
}

function render(props: Partial<Parameters<typeof AgentPanel>[0]> = {}) {
  const tree = draw(props);
  commit();
  return tree;
}
function draw(props: Partial<Parameters<typeof AgentPanel>[0]> = {}) {
  harness.cursor = 0;
  return AgentPanel({
    model: {} as never,
    source: "Original",
    reviewWorkspace: {
      entry: null,
      surface: null,
      projectRevision: 0,
      assetRevision: 0,
      readProject: () => null,
      accept: () => true,
      restoreFocus: vi.fn(),
    },
    scope: harness.host.scope,
    onScope: (scope) => { harness.host.scope = scope; },
    contextPaths: harness.host.contextPaths,
    onContextPaths: (next) => {
      harness.host.contextPaths = typeof next === "function" ? next(harness.host.contextPaths) : next;
    },
    projectEditing: false,
    onProjectEditing: vi.fn(),
    savedDrafts: harness.host.savedDrafts,
    ...props,
  });
}
function commit() {
  for (const effect of harness.effects.splice(0)) {
    const cleanup = effect();
    if (cleanup) harness.cleanups.push(cleanup);
  }
}

const changedResult = (outcome = "compiled_clean") => ({
  outcome,
  finalSource: "Changed",
  blocks: [{ search: "Original", replace: "Changed" }],
});
const recorded = () => harness.appendMessage.mock.calls.map(([, message]) => message.text);

beforeEach(() => {
  vi.clearAllMocks();
  harness.cursor = 0;
  harness.slots = [];
  harness.effects = [];
  harness.cleanups = [];
  harness.activeId = "session";
  harness.sessions = [];
  harness.host = { contextPaths: [], scope: "active", savedDrafts: { current: {} } };
  Object.assign(harness.agent, { result: null, events: [], running: false, stopped: false, error: null });
});
afterEach(() => {
  for (const cleanup of harness.cleanups) cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("AgentPanel checkpoint lifetime", () => {
  it.each(["unmount", "new request", "unchanged"])(
    "guards checkpoint completion when %s",
    async (action) => {
      let resolveCheckpoint!: (id: string) => void;
      const checkpoint = new Promise<string>((resolve) => {
        resolveCheckpoint = resolve;
      });
      const commit = vi.fn(() => true);
      const autoAccept = autoSeam({ checkpoint: () => checkpoint, commit });
      composer(render({ autoAccept })).onSend();
      harness.agent.result = changedResult();
      render({ autoAccept });
      if (action === "unmount") {
        for (const cleanup of harness.cleanups) cleanup();
      } else if (action === "new request") {
        // The finished draft blocks its own chat; another chat can still start.
        harness.activeId = "other";
        composer(render({ autoAccept })).onRequestChange("Another request");
        composer(render({ autoAccept })).onSend();
      }
      resolveCheckpoint("checkpoint");
      await checkpoint;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(commit).toHaveBeenCalledTimes(action === "unchanged" ? 1 : 0);
    },
  );

  it("reveals the review when saving the restore point hangs", async () => {
    vi.useFakeTimers();
    const commit = vi.fn(() => true);
    const autoAccept = autoSeam({ checkpoint: () => new Promise<string>(() => {}), commit });
    composer(render({ autoAccept })).onSend();
    harness.agent.result = changedResult();
    render({ autoAccept });
    const saving = render({ autoAccept });
    expect(proposal(saving)).toBeUndefined();
    expect(textOf(saving, "agent-auto-saving")).toMatch(/restore point/);

    await vi.advanceTimersByTimeAsync(15_000);
    const settled = render({ autoAccept });
    expect(proposal(settled)).toBeDefined();
    expect(textOf(settled, "agent-auto-saving")).toBeUndefined();
    expect(textOf(settled, "agent-auto-fallback")).toMatch(/took too long/);
    expect(commit).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<InAppAutoSeam>, string?]>([
    ["restore point could not be saved", { checkpoint: async () => null }],
    ["restore point could not be saved", { checkpoint: () => Promise.reject(new Error("quota")) }],
    ["project changed", { revision: vi.fn().mockReturnValueOnce("1").mockReturnValue("2") }],
    ["overlaps a newer edit", { commit: () => false }],
    ["did not compile cleanly", {}, "max_iters_reached"],
  ])("says why Auto left the draft for review: %s", async (reason, overrides, outcome) => {
    const autoAccept = autoSeam(overrides);
    composer(render({ autoAccept })).onSend();
    harness.agent.result = changedResult(outcome);
    render({ autoAccept });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const settled = render({ autoAccept });
    expect(proposal(settled)).toBeDefined();
    expect(textOf(settled, "agent-auto-fallback")).toContain(reason);
  });
});

describe("AgentPanel notices", () => {
  it("keeps the reason of a refused Send until a run starts, unlike a success", () => {
    vi.useFakeTimers();
    composer(render()).onSend();
    harness.agent.result = changedResult();
    render();
    composer(render()).onRequestChange("Next request");
    composer(render()).onSend();
    const shown = (kind: string) => textOf(render(), `agent-toast-${kind}`) !== undefined;
    expect([shown("finished"), shown("error")]).toEqual([true, true]);
    vi.advanceTimersByTime(5_000);
    expect([shown("finished"), shown("error")]).toEqual([false, true]);
    harness.activeId = "other";
    composer(render()).onRequestChange("Next request");
    composer(render()).onSend();
    expect(shown("error")).toBe(false);
  });
});

describe("AgentPanel composer text", () => {
  const send = (text: string) => {
    composer(render()).onRequestChange(text);
    composer(render()).onSend();
    return composer(render()).request;
  };

  it.each([
    ["stopped", { stopped: true }, "Partial answer\n\nStopped by you"],
    ["failed", { error: "Offline" }, "Partial answer\n\nOffline"],
  ])("returns the prompt and keeps the partial answer of a %s run", (_, end, message) => {
    expect(send("Paid question")).toBe("");
    Object.assign(harness.agent, { events: [{ type: "assistant_text", text: "Partial answer" }], ...end });
    render();
    expect(composer(render()).request).toBe("Paid question");
    expect(recorded()).toEqual(["Paid question", message]);
  });

  it("does not replace text typed while the stopped run was active", () => {
    send("First question");
    composer(render()).onRequestChange("Next question");
    harness.agent.stopped = true;
    render();
    expect(composer(render()).request).toBe("Next question");
  });

  it("keeps the text of each chat, also when a diagnostic action starts a run", () => {
    composer(render()).onRequestChange("Longer request");
    harness.activeId = "other";
    expect(composer(render()).request).toBe("");
    harness.activeId = "session";
    render({ pendingRun: { request: "Explain the error", nonce: 1 } });
    expect(harness.agent.run.mock.lastCall![0]).toBe("Explain the error");
    expect(composer(render()).request).toBe("Longer request");
  });

  /** Opening another file replaces the panel: the old one goes after the new one rendered. */
  const openOtherFile = () => {
    const leave = harness.cleanups.splice(0);
    Object.assign(harness, { slots: [], effects: [], cursor: 0 });
    draw();
    for (const cleanup of leave) cleanup();
    harness.agent.running = false;
    commit();
  };

  it("keeps the text of every chat when another file is opened", () => {
    composer(render()).onRequestChange("Longer request");
    harness.activeId = "other";
    composer(render()).onRequestChange("Other request");
    openOtherFile();
    expect(composer(render()).request).toBe("Other request");
    harness.activeId = "session";
    expect(composer(render()).request).toBe("Longer request");
  });

  it("gives the prompt of a run back that opening another file stopped", () => {
    send("Paid question");
    harness.agent.running = true;
    render();
    openOtherFile();
    expect(composer(render()).request).toBe("Paid question");
  });

  it("records a refinement in the chat and refuses one while another run is active", () => {
    send("Write it");
    harness.agent.result = changedResult();
    render();
    const review = proposal(render())!;
    expect(review.onRefine("make it shorter")).toBe(true);
    expect(recorded().at(-1)).toBe("Refine: make it shorter");
    harness.agent.run.mockClear();
    harness.agent.running = true;
    expect(review.onRefine("more formal")).toBe(false);
    expect(harness.agent.run).not.toHaveBeenCalled();
  });
});

describe("AgentPanel document context", () => {
  const files = ["/main.typ", "/notes.typ", "/data.typ"].map((path) => ({ path, text: `text of ${path}` }));
  const props = { activeFilePath: "/main.typ", mentionFiles: () => files };
  const send = (text: string) => {
    composer(render(props)).onRequestChange(text);
    composer(render(props)).onSend();
    return harness.agent.run.mock.lastCall![0] as string;
  };

  it("attaches a file picked from the suggestions and offers to remove it", () => {
    expect(composer(render(props)).contextPaths).toEqual(["/main.typ"]);
    composer(render(props)).onMention("/notes.typ");
    expect(composer(render(props)).contextPaths).toEqual(["/main.typ", "/notes.typ"]);
    expect(send("Use @/notes.typ")).toContain("text of /notes.typ");
    expect(textOf(render(props), "agent-toast-error")).toBeUndefined();
    expect(textOf(render(props), "agent-context-files")).toHaveLength(1);
  });

  it("does not bring back files chosen before the scope went back to the active file", () => {
    harness.host.contextPaths = ["/data.typ"];
    composer(render(props)).onMention("/notes.typ");
    expect(composer(render(props)).contextPaths).toEqual(["/main.typ", "/notes.typ"]);
  });

  it("names a mentioned file that was not attached", () => {
    expect(send("Compare @/main.typ with @/notes.typ")).not.toContain("text of /notes.typ");
    const alert = find(render(props), (element) =>
      (element.props as Record<string, unknown>)?.["data-testid"] === "agent-toast-error");
    expect(JSON.stringify(alert)).toMatch(/Not attached[^"]*: \/notes\.typ"/);
  });

  it("does not widen a run that may read the selection only", () => {
    harness.host.scope = "selection";
    composer(render(props)).onMention("/notes.typ");
    expect(harness.host).toMatchObject({ scope: "selection", contextPaths: [] });
  });
});

describe("AgentPanel chat list", () => {
  const bar = () =>
    find(render(), (element) => element.type === SessionBar)!.props as Parameters<typeof SessionBar>[0];
  const used = (title: string, at: number) => ({
    ...makeSession(at),
    title,
    messages: [makeMessage({ role: "user", text: title, at })],
  });
  const click = (testId: string) =>
    (find(render(), (element) => (element.props as Record<string, unknown>)?.["data-testid"] === testId)!
      .props as { onClick: (event: { detail: number }) => void }).onClick({ detail: 1 });

  it("asks before a new chat removes the oldest conversation, not an empty one", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("window", { confirm });
    harness.sessions = Array.from({ length: MAX_SESSIONS }, (_, i) => used(`Chat ${i}`, 100 - i));
    harness.activeId = harness.sessions[0]!.id;
    bar().onNew();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(`“Chat ${MAX_SESSIONS - 1}”`));
    expect(harness.create).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    bar().onNew();
    expect(harness.create).toHaveBeenCalledOnce();

    confirm.mockClear();
    const spare = makeSession(1);
    harness.sessions.splice(5, 1, spare);
    bar().onNew();
    expect(harness.select).toHaveBeenCalledWith(spare.id);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not hand unsent text to a new chat", () => {
    harness.sessions = [used("Used", 2), makeSession(1)];
    harness.activeId = harness.sessions[1]!.id;
    composer(render()).onRequestChange("Not sent yet");
    harness.activeId = harness.sessions[0]!.id;
    bar().onNew();
    expect(harness.select).not.toHaveBeenCalled();
    expect(harness.create).toHaveBeenCalledOnce();
  });

  it("offers a deleted conversation back for eight seconds", () => {
    vi.useFakeTimers();
    const [first, second] = [used("First", 2), used("Second", 1)];
    harness.sessions = [first, second];
    harness.activeId = first.id;
    expect(bar().onDelete(first.id)).toBe(true);
    expect(harness.remove).toHaveBeenCalledWith(first.id);
    harness.sessions = [second];
    harness.activeId = second.id;
    vi.advanceTimersByTime(7_900);
    click("agent-undo-delete");
    expect(harness.restore).toHaveBeenCalledWith(first, true);
    expect(textOf(render(), "agent-undo-delete")).toBeUndefined();

    bar().onDelete(second.id);
    vi.advanceTimersByTime(8_000);
    expect(textOf(render(), "agent-undo-delete")).toBeUndefined();
  });
});
