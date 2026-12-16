import type { CompletionSource } from "@codemirror/autocomplete";
import { mathScope } from "../components/writing-completion.js";
import { filterCommands, isAvailable, type Command } from "./registry.js";

export interface AuthoringTool {
  section: "Visuals" | "Writing" | "Import";
  icon: string;
  hint: string;
  testId?: string;
}

export type Preferences = { pinned: string[]; recent: string[] };

export function prioritize(
  commands: Command[],
  prefs: Preferences,
  selection: boolean,
) {
  const remaining = new Map(commands.map((c) => [c.id, c]));
  const result: Command[] = [];
  function promote(ids: string[], group: string) {
    for (const id of ids) {
      const command = remaining.get(id);
      if (command && isAvailable(command)) {
        result.push({ ...command, group });
        remaining.delete(id);
      }
    }
  }
  promote(prefs.pinned, "Pinned");
  if (selection)
    promote(
      ["review-selection", "revise-selection", "generate-image", "add-citation", "equation-inline"],
      "For selection",
    );
  promote(prefs.recent, "Recent");
  return [...result, ...remaining.values()];
}

export function insertTools(commands: Command[]) {
  const order = new Map(
    [
      "add-citation",
      "insert-reference",
      "insert-table",
      "equation-inline",
      "equation-display",
      "insert-image",
      "generate-image",
      "generate-figure",
      "generate-plot",
      "import-document",
      "ask-ai",
    ].map((id, i) => [id, i]),
  );
  return commands
    .filter((c) => c.tool && isAvailable(c))
    .map((c) => ({ ...c, group: c.tool!.section }))
    .sort(
      (a, b) =>
        (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size),
    );
}

// Keep normal typing in CodeMirror. Only accepting a live completion consumes
// the slash expression. Escape, paths, comments and IME input stay native.
export function slashSource(read: () => Command[]): CompletionSource {
  return (context) => {
    const { state, pos } = context;
    const line = state.doc.lineAt(pos);
    if (
      state.readOnly ||
      state.selection.ranges.length !== 1 ||
      !state.selection.main.empty ||
      line.to !== pos ||
      !/^\s*\/[\w-]*$/.test(line.text)
    )
      return null;
    const from = line.from + line.text.indexOf("/");
    if (mathScope(state.sliceDoc(0, from)) !== "markup") return null;
    const token = state.sliceDoc(from, pos);
    const matches = filterCommands(insertTools(read()), token.slice(1));
    if (!matches.length) return null;
    return {
      from,
      filter: false,
      options: matches.map((command) => ({
        type: "authoring",
        label: command.title,
        detail: command.ai ? "AI" : command.tool!.section,
        apply(view, _completion, start, end) {
          const live = read().find((c) => c.id === command.id);
          const { state } = view;
          if (
            !live ||
            !isAvailable(live) ||
            state.readOnly ||
            !state.selection.main.empty ||
            state.selection.main.head !== end ||
            state.sliceDoc(start, end) !== token
          )
            return;
          view.dispatch({
            changes: { from: start, to: end },
            selection: { anchor: start },
          });
          live.run();
        },
      })),
    };
  };
}
