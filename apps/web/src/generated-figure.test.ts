import { describe, it, expect, vi } from "vitest";
import type { LanguageModelClient } from "@galley/agent";
import {
  draftFigureText,
  figureRange,
  figureFilename,
  illustrationPrompt,
} from "./generated-figure.js";
import { placeSnippet } from "./writing-insert.js";

describe("Illustrating a selected passage", () => {
  const target = {
    fileId: "f",
    path: "/main.typ",
    source: "One.\n\nOne. More.\n \nFinal.",
    from: 6,
    to: 9,
  };
  it("uses the chosen occurrence and preserves the entire paragraph", () => {
    const range = figureRange(target, "paragraph");
    expect(placeSnippet(target.source, range, "#figure()")).toBe(
      "One.\n\nOne. More.\n\n#figure()\n \nFinal.",
    );
    expect(figureRange(target, "replace")).toEqual({ from: 6, to: 9 });
    expect(figureRange(target, "end").from).toBe(target.source.length);
    expect(figureRange({ ...target, from: 3, to: 3 }, "paragraph")).toEqual({
      from: 3,
      to: 3,
    });
    expect(
      figureRange(
        { ...target, source: "Text\n== Heading", from: 0, to: 3 },
        "paragraph",
      ).from,
    ).toBe(4);
  });
  it("keeps the approved excerpt separate and never truncates it", () => {
    expect(illustrationPrompt("", "", "Scientific")).toBe("");
    expect(illustrationPrompt("", " A blue square ", "")).toBe("A blue square");
    expect(illustrationPrompt("Passage", "", "Diagram")).toContain(
      "Style: Diagram\n\nPassage:\nPassage",
    );
    expect(illustrationPrompt("x".repeat(4001), "", "").length).toBeGreaterThan(
      4000,
    );
  });
  it("sends one image with its actual prompt and no tools, rejects partial text and honours cancellation", async () => {
    const step = vi
      .fn()
      .mockResolvedValueOnce({
        text: JSON.stringify({ caption: " Result ", altText: "Two lines" }),
      })
      .mockResolvedValueOnce({ text: '{"caption":"Only"}' });
    const model = { step } as unknown as LanguageModelClient;
    const file = new File(["test"], "figure.png", { type: "image/png" });
    const request = new AbortController();
    const run = () => draftFigureText(model, file, "Excerpt", request.signal);
    await expect(run()).resolves.toEqual({
      caption: "Result",
      altText: "Two lines",
    });
    expect(step).toHaveBeenCalledTimes(1);
    expect(step.mock.calls[0]![0]).toMatchObject({
      tools: [],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Excerpt" },
            { type: "image", mimeType: "image/png" },
          ],
        },
      ],
    });
    await expect(run()).rejects.toThrow();
    request.abort();
    await expect(run()).rejects.toThrow();
    expect(step).toHaveBeenCalledTimes(2);
  });
});

describe("generated figure filenames", () => {
  it("uses the first useful source and preserves non-English words", () => {
    expect(
      figureFilename("image/png", [
        "The image",
        "A diagram of the solar system",
        "Other",
      ]),
    ).toBe("solar-system.png");
    expect(
      figureFilename("image/jpeg", ["Crea un’immagine della città di Napoli"]),
    ).toBe("città-napoli.jpg");
    expect(figureFilename("image/webp", ["星空 海辺"])).toBe("星空-海辺.webp");
  });
  it("keeps the detected format and prevents paths or markup in custom names", () => {
    expect(figureFilename("image/png", ["Blue"], '../"Red" / tile.jpg')).toBe(
      "red-tile.png",
    );
    expect(figureFilename("image/jpeg", ["Blue"], "....")).toBe("blue.jpg");
    expect(figureFilename("image/png", ["🎨"])).toBe("figure.png");
    expect(figureFilename("image/png", [], "NUL")).toBe("figure-nul.png");
    expect(() => figureFilename("text/html", ["Test"])).toThrow();
  });
  it("stays short even for long captions and unbroken names", () => {
    expect(
      figureFilename("image/png", ["red red blue green black yellow"]),
    ).toBe("red-blue-green-black.png");
    expect(figureFilename("image/png", ["x".repeat(200)])).toBe(
      "x".repeat(40) + ".png",
    );
  });
});
