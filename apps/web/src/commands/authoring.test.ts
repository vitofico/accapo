import { describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { CompletionContext } from "@codemirror/autocomplete";
import { prioritize, slashSource } from "./authoring.js";
import { filterCommands, type Command } from "./registry.js";

const citation: Command = {
  id: "add-citation",
  title: "Add a citation",
  keywords: ["cite", "doi"],
  group: "Insert",
  run: vi.fn(),
  tool: { section: "Writing", hint: "DOI", icon: "❝" },
};
const plot: Command = {
  ...citation,
  id: "plot",
  title: "Create plot",
  keywords: ["plot"],
};
const disabled: Command = { ...citation, id: "hidden", available: () => false };
const other: Command = {
  id: "other",
  title: "Search",
  group: "Project",
  run: vi.fn(),
};
const commands = [plot, citation, other, disabled];

describe("authoring commands", () => {
  it("prioritizes available favorites, selection and recent without duplicates", () => {
    const order = prioritize(
      commands,
      {
        pinned: ["hidden", "plot", "plot"],
        recent: ["missing", "other", "add-citation"],
      },
      true,
    );
    expect(order.map((c) => c.group)).toEqual([
      "Pinned",
      "For selection",
      "Recent",
      "Insert",
    ]);
    expect(order.map((c) => c.id)).toEqual([
      "plot",
      "add-citation",
      "other",
      "hidden",
    ]);
  });
  it("keeps a title word ahead of an alias and supports combinations", () => {
    expect(
      filterCommands([{ ...other, keywords: ["plot"] }, plot], "plot")[0],
    ).toBe(plot);
    expect(filterCommands([plot, citation], "add doi")).toEqual([citation]);
  });
  function complete(doc: string, pos = doc.length) {
    const state = EditorState.create({ doc, selection: { anchor: pos } });
    return slashSource(() => commands)(
      new CompletionContext(state, pos, false),
    );
  }
  it.each([
    "//",
    "/*",
    '#image("/cite',
    "/a/b",
    "word /cite",
    "/*\n/cite",
    "`\n/cite",
    "$ x\n/cite",
    "/cite/",
  ])("skips %s", async (text) => {
    expect(await complete(text)).toBeNull();
  });
  it("only offers available tools on a blank line", async () => {
    expect(await complete("/cite text", 5)).toBeNull();
    expect((await complete("Hello\n  /"))?.options.map((c) => c.label)).toEqual(
      ["Add a citation", "Create plot"],
    );
    expect((await complete("/cite"))?.options[0]?.label).toBe("Add a citation");
  });
});
