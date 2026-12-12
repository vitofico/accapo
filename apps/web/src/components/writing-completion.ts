import {
  snippetCompletion,
  type CompletionSource,
} from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { buildLabelIndex } from "@galley/agent";
import { maskMarkup, type SourceFile } from "../writing-paths.js";

export function labelTargets(files: SourceFile[]) {
  const locations = new Map<string, string[]>();
  for (const file of files.filter((f) => /\.typ$/i.test(f.path))) {
    let offset = 0,
      line = 1;
    for (const { name, start } of buildLabelIndex(maskMarkup(file.text).text)
      .defs) {
      const paths = locations.get(name) ?? [];
      while (offset < start) if (file.text[offset++] === "\n") line++;
      paths.push(file.path + " · " + line);
      locations.set(name, paths);
    }
  }
  return locations;
}
export function mathScope(prefix: string) {
  const masked = maskMarkup(prefix);
  if (masked.unclosed) return "skip";
  return (masked.text.match(/\$/g)?.length ?? 0) % 2 ? "math" : "markup";
}
export const completeMath: CompletionSource = (context) => {
  const token = context.matchBefore(/[\w]*/);
  if (!token || (!context.explicit && !token.text)) return null;
  if (mathScope(context.state.sliceDoc(0, context.pos)) !== "math") return null;
  return {
    from: token.from,
    options: [
      snippetCompletion("frac(#{numerator}, #{denominator})", {
        label: "frac",
        detail: "fraction",
      }),
      snippetCompletion("mat(#{a}, #{b}; #{c}, #{d})", {
        label: "mat",
        detail: "matrix",
      }),
      snippetCompletion("sqrt(#{value})", {
        label: "sqrt",
        detail: "square root",
      }),
      snippetCompletion("#{x} &= #{a} \\ &= #{b}", {
        label: "aligned",
        detail: "derivation",
      }),
      ...[
        "alpha",
        "beta",
        "gamma",
        "delta",
        "epsilon",
        "theta",
        "pi",
        "lambda",
        "infinity",
        "sum",
        "integral",
      ].map((label) => ({ label, detail: "math" })),
    ],
    validFor: /^\w*$/,
  };
};
export function wrapEquation(view: EditorView, display: boolean) {
  if (view.state.readOnly) return;
  const { from, to } = view.state.selection.main;
  const prefix = view.state.sliceDoc(0, from),
    body = view.state.sliceDoc(from, to);
  if (
    mathScope(prefix) !== "markup" ||
    mathScope(body) !== "markup" ||
    body.includes("$")
  )
    return;
  const open = display ? "$ " : "$",
    close = display ? " $" : "$";
  const content = body || "x";
  view.dispatch({
    changes: { from, to, insert: open + content + close },
    selection: {
      anchor: from + open.length,
      head: from + open.length + content.length,
    },
    scrollIntoView: true,
  });
  view.focus();
}
