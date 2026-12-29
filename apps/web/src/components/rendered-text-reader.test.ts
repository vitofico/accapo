import type * as Compiler from "@galley/compiler";
import type { PreviewSourceMap } from "@galley/shared";
import { expect, it, vi } from "vitest";

/** Keeps each hook's value between renders, without a DOM. */
const hooks = vi.hoisted(() => {
  const slots: { value: unknown; deps?: readonly unknown[] }[] = [];
  let next = 0;
  const slot = (init: () => unknown) => {
    const index = next++;
    return (slots[index] ??= { value: init() });
  };
  return {
    start: () => (next = 0),
    useEffect: () => {},
    useRef: (initial: unknown) => slot(() => ({ current: initial })).value,
    useState(initial: unknown) {
      const held = slot(() => initial);
      return [
        held.value,
        (value: unknown) => {
          held.value = typeof value === "function" ? value(held.value) : value;
        },
      ];
    },
    useMemo(make: () => unknown, deps: readonly unknown[]) {
      const held = slot(() => undefined);
      if (!held.deps || deps.some((dep, i) => dep !== held.deps![i])) {
        held.value = make();
        held.deps = deps;
      }
      return held.value;
    },
  };
});
vi.mock("react", () => hooks);
const lookup = vi.hoisted(() => vi.fn(() => ({ line: 1, column: 0 })));
vi.mock("@galley/compiler", async (original) => ({
  ...(await original<typeof Compiler>()),
  lookupSourceAtPoint: lookup,
  parseSvgTextRuns: () =>
    ["One", "Two"].map((text, i) => ({
      page: 0,
      text,
      rect: { x: 0, y: i * 20, width: 10, height: 10 },
    })),
}));
import { RenderedTextReader } from "./RenderedTextReader.js";

interface Element {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
}
function all(node: unknown, found: Element[] = []): Element[] {
  if (Array.isArray(node)) for (const child of node) all(child, found);
  else if (node && typeof node === "object" && "props" in node) {
    found.push(node as Element);
    all((node as Element).props.children, found);
  }
  return found;
}

it("looks passages up only once their links show, and once per document", () => {
  const sourceMap = { sources: [], entries: [] } as unknown as PreviewSourceMap;
  const files = [{ fileId: "main", path: "/main.typ", text: "One Two" }];
  const render = () => {
    hooks.start();
    // The caller passes new functions on every scroll.
    return all(
      RenderedTextReader({
        svg: "<svg/>",
        sourceMap,
        files,
        onLeave: () => {},
        onSourceClick: () => {},
      }),
    );
  };
  const type = (value: string) =>
    (
      render().find((e) => e.props["aria-label"] === "Find in proof")!.props
        .onChange as (event: unknown) => void
    )({ target: { value } });
  const links = () =>
    render().filter((e) => e.props.className === "reader-source");

  type("One");
  expect(links()).toHaveLength(0);
  expect(lookup).not.toHaveBeenCalled();

  const toggle = render().find(
    (e) =>
      "aria-pressed" in e.props && e.props.children === "Show passage links",
  )!;
  (toggle.props.onClick as () => void)();
  expect(links()).toHaveLength(2);
  expect(lookup).toHaveBeenCalledTimes(2);
  type("Two");
  expect(links()).toHaveLength(2);
  expect(lookup).toHaveBeenCalledTimes(2);
});
