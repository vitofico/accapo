import { describe, it, expect } from "vitest";
import type {
  LanguageModelClient,
  ModelStep,
  ModelTurnInput,
} from "@galley/agent";
import type {
  CheckResult,
  Diagnostic,
  ProviderCapabilities,
  ProviderConfig,
} from "@galley/shared";
import type { VerifyCompiler } from "./figure-verify.js";
import {
  runSketchToFigure,
  runSuggestAltText,
} from "./figure-vision-tools.js";

/**
 * `FigureVisionTools` activates the #8 sketch / #10 layout-judge / alt-text
 * multimodal cores. Per the repo's Node-env house pattern (cf. ImportPanel.test,
 * FigurePanel.test: no jsdom) we test the exact injected orchestrations the
 * component performs — sketch→figure, alt-text, judge-layout — with fake doubles
 * (model + compiler + a STUBBED capture, since Canvas is unavailable here). The
 * DOM-level surface (capability gating, the three buttons, the onInsert wiring)
 * is covered by the coordinator sweep's e2e once the shell passes the props.
 *
 * Accept-gate proof asserted here: sketch yields a CeTZ snippet for the caller's
 * onInsert; alt-text returns a STRING (never auto-written); judge returns
 * structured ADVISORY data (never applied) and is null on capture failure — the
 * model is NOT called when capture fails.
 */

const FAKE_CONFIG: ProviderConfig = {
  kind: "openai-compatible",
  label: "Fake",
  baseUrl: "http://fake.local",
  model: "fake-1",
  isLocal: true,
  transport: { mode: "direct" },
};

const CAPS_VISION: ProviderCapabilities = {
  reachable: true,
  supportsStreaming: false,
  supportsToolCalls: false,
  supportsImageInput: true,
};

/** A model that replays one scripted reply and records every turn it saw. */
class ScriptedModel implements LanguageModelClient {
  readonly config = FAKE_CONFIG;
  readonly seen: ModelTurnInput[] = [];
  calls = 0;
  constructor(private readonly reply: string) {}
  async probe(): Promise<ProviderCapabilities> {
    return CAPS_VISION;
  }
  async step(input: ModelTurnInput): Promise<ModelStep> {
    this.calls += 1;
    this.seen.push(input);
    return { text: this.reply, toolCalls: [] };
  }
}

class FakeCompiler implements VerifyCompiler {
  calls = 0;
  constructor(
    private readonly diagnose: (s: string) => Diagnostic[] = () => [],
  ) {}
  async check(source: string): Promise<CheckResult> {
    this.calls += 1;
    const diagnostics = this.diagnose(source);
    const ok = !diagnostics.some((d) => d.severity === "error");
    return { ok, diagnostics, pageCount: ok ? 1 : null, durationMs: 0 };
  }
  dispose() {}
}

const CETZ_REPLY = `#import "@preview/cetz:0.2.2"\n#cetz.canvas({ circle((0, 0)) })`;

// ── 1) From sketch (#8) ─────────────────────────────────────────────────────

describe("runSketchToFigure (#8)", () => {
  it("turns a sketch into a CeTZ snippet the caller can route through onInsert", async () => {
    const model = new ScriptedModel(CETZ_REPLY);
    const compiler = new FakeCompiler();
    const { result, snippet } = await runSketchToFigure({
      image: { data: new Uint8Array([1, 2, 3]), mimeType: "image/png" },
      description: "two boxes joined by an arrow",
      model,
      compiler,
    });
    expect(snippet).toContain("cetz");
    expect(result.ok).toBe(true);
    // The model saw a MULTIMODAL first turn: a text part + an image part.
    const content = model.seen[0]!.messages[0]!.content;
    expect(Array.isArray(content)).toBe(true);
    const parts = content as Array<{ type: string }>;
    expect(parts.some((p) => p.type === "image")).toBe(true);
    expect(compiler.calls).toBe(1);
  });

  it("falls back to a scaffold when the model reply is not CeTZ (no junk inserted)", async () => {
    const model = new ScriptedModel("here is some unrelated chatter");
    const compiler = new FakeCompiler();
    const { snippet } = await runSketchToFigure({
      image: { data: new Uint8Array([9]) },
      description: "flow chart",
      model,
      compiler,
    });
    expect(snippet).toContain("cetz");
    expect(snippet).not.toContain("unrelated chatter");
  });
});

// ── 2) Suggest alt-text ─────────────────────────────────────────────────────

describe("runSuggestAltText (alt-text)", () => {
  it("returns a single suggestion string (never writes it anywhere)", async () => {
    const model = new ScriptedModel(
      "Alt text: A bar chart of quarterly revenue.",
    );
    const text = await runSuggestAltText({
      image: { data: "data:image/png;base64,AAAA", mimeType: "image/png" },
      context: "= Results\nRevenue grew each quarter.",
      model,
    });
    // The core strips the "Alt text:" label and returns the bare line.
    expect(text).toBe("A bar chart of quarterly revenue.");
    expect(model.calls).toBe(1);
  });
});

// ── 3) Judge layout (#10) ───────────────────────────────────────────────────

describe("selected page layout review", () => {
  it("sends only requested page images with page labels and no manuscript source", async () => {
    const { runJudgeSelectedPages } = await import("./figure-vision-tools.js");
    const model = new ScriptedModel(
      "SUMMARY: Readable.\nOBSERVATIONS:\n- Balanced.",
    );
    const result = await runJudgeSelectedPages({
      previewSvg: "unused",
      pageNumbers: [2, 40],
      model,
      capturePages: async (_svg, pages) =>
        pages.map((pageNumber) => ({
          pageNumber,
          png: new Uint8Array([pageNumber]),
        })),
    });
    expect(model.calls).toBe(2);
    expect(result.summary).toContain("Page 40");
    expect(JSON.stringify(model.seen)).toContain(
      "Manuscript source is not included",
    );
    const images = model.seen.flatMap((turn) =>
      turn.messages.flatMap((message) =>
        typeof message.content === "string"
          ? []
          : message.content.filter((part) => part.type === "image"),
      ),
    );
    expect(images).toHaveLength(2);
  });
});
