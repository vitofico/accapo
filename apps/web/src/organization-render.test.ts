import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Compiler } from "@galley/compiler";
import type { ProjectInput, RenderResult } from "@galley/shared";
import {
  createServerCompiler,
  initCompiler,
  readServerUrlInputs,
} from "./compiler-assets.js";
import {
  FALLBACK_REASON,
  PACKAGES_ON_SERVER_REASON,
} from "./components/compiler-mode.js";
import { verifyOrganization } from "./organization-render.js";

vi.mock("./compiler-assets.js", () => ({
  createServerCompiler: vi.fn(),
  initCompiler: vi.fn(),
  readServerUrlInputs: vi.fn(),
}));

const original: ProjectInput = {
  kind: "project",
  main: "/main.typ",
  files: [{ path: "/main.typ", text: "= One\n#pagebreak()\n= Two" }],
};
const organized: ProjectInput = {
  ...original,
  files: [
    { path: "/main.typ", text: '= One\n#pagebreak()\n#include "two.typ"' },
    { path: "/two.typ", text: "= Two" },
  ],
};

function render(id = "a", pages = 2, glyph = "M0 0 L1 2"): RenderResult {
  const groups = Array.from(
    { length: pages },
    (_, i) =>
      `<g class="typst-page" transform="translate(0, ${i * 100})" data-tid="${id}${i}" data-page-width="80" data-page-height="100"><use href="#g"/></g>`,
  ).join("");
  return {
    ok: true,
    diagnostics: [],
    pageCount: pages,
    durationMs: 1,
    pages: [
      {
        index: 0,
        widthPt: 80,
        heightPt: 100,
        svg: `<svg class="typst-doc"><defs><path id="g" d="${glyph}"/></defs>${groups}</svg>`,
      },
    ],
  };
}

function fake() {
  return {
    render: vi.fn<Compiler["render"]>().mockResolvedValue(render()),
    dispose: vi.fn(),
    cancel: vi.fn(),
    check: vi.fn(),
    export: vi.fn(),
  } satisfies Compiler;
}

describe("workspace organization proof", () => {
  let local: ReturnType<typeof fake>;
  let remote: ReturnType<typeof fake>;
  let controller: AbortController;
  beforeEach(() => {
    vi.resetAllMocks();
    controller = new AbortController();
    local = fake();
    remote = fake();
    vi.mocked(readServerUrlInputs).mockReturnValue({
      envUrl: "https://compiler.example",
    });
    vi.mocked(initCompiler).mockResolvedValue(local);
    vi.mocked(createServerCompiler).mockReturnValue(remote);
  });

  it("counts every page in a combined SVG and ignores generated tracking IDs", async () => {
    local.render
      .mockResolvedValueOnce(render("before"))
      .mockResolvedValueOnce(render("after"));
    await expect(
      verifyOrganization(original, organized, "local", controller.signal),
    ).resolves.toBe(2);
    expect(local.render.mock.calls).toEqual([[original], [organized]]);
    expect(local.dispose).toHaveBeenCalledOnce();
    expect(createServerCompiler).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...render(), ok: false }, "does not compile"],
    [{ ...render(), pages: [] }, "missing"],
    [
      {
        ...render(),
        diagnostics: [{ severity: "error", message: "oops" }],
      },
      "does not compile",
    ],
    [
      {
        ...render(),
        diagnostics: [{ severity: "warning", message: "oops" }],
      },
      "warnings",
    ],
    [{ ...render(), pageCount: 3 }, "every page"],
    [render("b", 501), "too large"],
    [render("b", 1), "page count"],
    [render("b", 2, "M0 0 L1 2.00001"), "document changed"],
  ] satisfies [RenderResult, string][])(
    "blocks a candidate with %s",
    async (candidate, reason) => {
      local.render
        .mockResolvedValueOnce(render())
        .mockResolvedValueOnce(candidate);
      await expect(
        verifyOrganization(original, organized, "auto", controller.signal),
      ).rejects.toThrow(reason);
      expect(local.dispose).toHaveBeenCalledOnce();
      expect(createServerCompiler).not.toHaveBeenCalled();
    },
  );

  it("stops at a broken baseline", async () => {
    local.render.mockResolvedValueOnce({ ...render(), ok: false });
    await expect(
      verifyOrganization(original, organized, "local", controller.signal),
    ).rejects.toThrow("current project");
    expect(local.render).toHaveBeenCalledOnce();
    expect(local.dispose).toHaveBeenCalledOnce();
  });

  it("restarts both renders on the configured server after an Auto transport failure", async () => {
    const status = vi.fn();
    local.render
      .mockResolvedValueOnce(render())
      .mockRejectedValueOnce(new Error("worker unavailable"));
    await expect(
      verifyOrganization(
        original,
        organized,
        "auto",
        controller.signal,
        status,
      ),
    ).resolves.toBe(2);
    expect(status).toHaveBeenCalledWith(FALLBACK_REASON);
    expect(remote.render.mock.calls).toEqual([[original], [organized]]);
    expect(local.dispose).toHaveBeenCalledOnce();
    expect(remote.dispose).toHaveBeenCalledOnce();
  });

  it("honors package routing without ever promoting explicit Local mode", async () => {
    const packages = {
      ...original,
      files: [{ path: "/main.typ", text: '#import "@preview/cetz:0.3.0"' }],
    };
    const status = vi.fn();
    local.render.mockRejectedValueOnce(new Error("private details"));
    await expect(
      verifyOrganization(packages, packages, "local", controller.signal),
    ).rejects.toThrow("Could not render");
    expect(createServerCompiler).not.toHaveBeenCalled();
    await verifyOrganization(
      packages,
      packages,
      "auto",
      controller.signal,
      status,
    );
    expect(status).toHaveBeenCalledWith(PACKAGES_ON_SERVER_REASON);
    expect(remote.render).toHaveBeenCalledTimes(2);
    vi.mocked(readServerUrlInputs).mockReturnValue({});
    await expect(
      verifyOrganization(packages, packages, "auto", controller.signal),
    ).rejects.toThrow("packages");
    expect(createServerCompiler).toHaveBeenCalledOnce();
  });

  it("disposes a worker initialized after cancellation", async () => {
    const checking = verifyOrganization(
      original,
      organized,
      "auto",
      controller.signal,
    );
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(local.dispose).toHaveBeenCalledOnce();
    expect(local.render).not.toHaveBeenCalled();
    expect(createServerCompiler).not.toHaveBeenCalled();
  });

  it("drops a stale first render without starting the second job", async () => {
    remote.render.mockImplementationOnce(async () => {
      controller.abort();
      return render();
    });
    await expect(
      verifyOrganization(original, organized, "server", controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(remote.dispose).toHaveBeenCalledOnce();
    expect(remote.render).toHaveBeenCalledOnce();
    expect(initCompiler).not.toHaveBeenCalled();
  });
});
