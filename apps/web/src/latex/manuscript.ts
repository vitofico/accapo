import type { ProjectSnapshot } from "@galley/collab";
import type { SyntaxNode } from "@lezer/common";
import { parser } from "codemirror-lang-typst/lezer";
import { children, equation, escapeTex } from "./math.js";
import type { Manuscript } from "./template.js";

const keyPattern = /^[a-zA-Z0-9][a-zA-Z0-9:._/-]*$/;
const whitespace = new Set([
  "Space",
  "Parbreak",
  "LineComment",
  "BlockComment",
]);
const ignored = new Set([
  ...whitespace,
  "LeftParen",
  "RightParen",
  "Comma",
  "Named",
]);
const positional = (n: SyntaxNode) =>
  children(n).filter((c) => !ignored.has(c.name));
const stringValue = (s: string) => {
  try {
    return JSON.parse(s) as string;
  } catch {
    return s.slice(1, -1);
  }
};
function resolve(from: string, path: string) {
  const segments = path.startsWith("/") ? [] : from.split("/").slice(1, -1);
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!segments.pop()) return "";
    } else segments.push(part);
  }
  return "/" + segments.join("/");
}

export type Attachment = { name: string; hash: string; path: string };

export function convertProject(
  snapshot: ProjectSnapshot,
  warn: (message: string) => void,
) {
  const files = new Map(
    snapshot.files.filter((f) => !f.deleted).map((f) => [f.path, f]),
  );
  const main = [...files.values()].find(
    (f) => f.fileId === snapshot.mainFileId,
  );
  if (!main || snapshot.duplicatePaths.length)
    throw new Error(
      "Choose a live main file and resolve duplicate paths before exporting.",
    );
  const binaries = new Map(
    snapshot.binaryFiles?.filter((b) => !b.deleted).map((b) => [b.path, b]),
  );
  const assets = new Map<string, Attachment>();
  const bibs = new Map<string, string>();
  const paper: Manuscript = {
    title: "",
    author: "",
    abstract: "",
    affiliation: "",
    body: "",
    bibliography: [],
  };
  const labels = new Set<string>();
  const citations = new Set<string>();
  const trees = new Map<string, SyntaxNode>();
  let budget = 2_000_000;
  function parse(path: string, stack: string[]): void {
    if (stack.includes(path) || stack.length >= 32)
      throw new Error("Circular or deeply nested include: " + path);
    const file = files.get(path);
    if (!file) throw new Error("Missing included file: " + path);
    budget -= file.text.length + 100;
    if (budget < 0)
      throw new Error(
        "Expanded manuscript exceeds the 2 million character export limit.",
      );
    const root = trees.get(path) ?? parser.parse(file.text).topNode;
    trees.set(path, root);
    // Gather labels across the entire include tree before resolving forward references.
    root.toTree().iterate({
      enter(n) {
        if (
          n.name === "Label" &&
          ["Typst", "Markup"].includes(n.node.parent?.name ?? "")
        )
          labels.add(file.text.slice(n.from + 1, n.to - 1));
        if (n.name === "ModuleInclude") {
          const str = n.node.getChild("Str");
          if (str)
            parse(
              resolve(path, stringValue(file.text.slice(str.from, str.to))),
              [...stack, path],
            );
        }
      },
    });
  }
  parse(main.path, []);

  function renderFile(path: string): string {
    const source = files.get(path)!.text;
    const raw = (n: SyntaxNode) => source.slice(n.from, n.to);
    const named = (args: SyntaxNode, key: string) =>
      args.getChildren("Named").find((n) => raw(n.firstChild!) === key)
        ?.lastChild;
    const literal = (n: SyntaxNode) => {
      warn(`${path}: exported as literal text: ${raw(n).slice(0, 70)}`);
      return "\\texttt{" + escapeTex(raw(n)) + "}";
    };
    function metadata(args: SyntaxNode) {
      for (const field of [
        "title",
        "author",
        "abstract",
        "affiliation",
      ] as const) {
        const value = named(args, field);
        if (value && raw(value) !== "none") paper[field] = render(value).trim();
      }
    }
    function reference(n: SyntaxNode, key: string, cite: boolean) {
      if (!keyPattern.test(key)) return literal(n);
      if (cite) citations.add(key);
      else if (!labels.has(key)) warn("Unknown label: " + key);
      const note = n.getChild("ContentBlock");
      return (
        (cite ? "\\cite" : "\\ref") +
        "{" +
        key +
        "}" +
        (note ? " (" + render(note) + ")" : "")
      );
    }
    function table(args: SyntaxNode): string {
      const col = named(args, "columns");
      const count =
        col?.name === "Array"
          ? positional(col).length
          : col
            ? Number(raw(col))
            : 1;
      const cells = positional(args).flatMap((c) =>
        c.name === "FuncCall" && raw(c.firstChild!) === "table.header"
          ? positional(c.lastChild!)
          : [c],
      );
      if (
        !Number.isInteger(count) ||
        count < 1 ||
        count > 50 ||
        cells.length % count
      )
        return literal(args);
      const rows: string[] = [];
      for (let i = 0; i < cells.length; i += count)
        rows.push(
          cells
            .slice(i, i + count)
            .map((value) => render(value))
            .join(" & "),
        );
      return (
        "\\begin{tabular}{" +
        "l".repeat(count) +
        "}\n" +
        rows.join(" \\\\\n") +
        "\n\\end{tabular}"
      );
    }
    function call(n: SyntaxNode, label: string): string {
      const name = raw(n.firstChild!);
      const args = n.lastChild!;
      const items = positional(args);
      const first = items[0];
      const last = items.at(-1);
      const str = first?.name === "Str" ? stringValue(raw(first)) : "";
      const file = resolve(path, str);
      switch (name) {
        case "cite":
        case "ref":
          if (first?.name === "Label" && items.length === 1)
            return reference(n, raw(first).slice(1, -1), name === "cite");
          break;
        case "bibliography":
          if (!str || !file.endsWith(".bib") || !files.has(file)) {
            warn(
              "A BibTeX file is missing or unsupported: " + raw(n).slice(0, 70),
            );
            return "";
          }
          if (!bibs.has(file)) {
            bibs.set(file, files.get(file)!.text);
            paper.bibliography.push("references" + bibs.size);
          }
          return "";
        case "image": {
          const image = binaries.get(file);
          const extension = file.match(/\.(png|jpe?g|pdf)$/i)?.[1];
          if (!extension || !image) return literal(n);
          if (!assets.has(file))
            assets.set(file, {
              name: `figure${assets.size + 1}.${extension.toLowerCase()}`,
              hash: image.hash,
              path: file,
            });
          return `\\includegraphics[width=\\linewidth]{${assets.get(file)!.name}}`;
        }
        case "table":
          return table(args);
        case "figure": {
          if (!first) break;
          const kind =
            first.name === "FuncCall" && raw(first.firstChild!) === "table"
              ? "table"
              : "figure";
          const caption = named(args, "caption");
          return [
            `\\begin{${kind}}`,
            "\\centering",
            render(first),
            caption
              ? `\\caption{${render(caption)}}`
              : label
                ? `\\refstepcounter{${kind}}`
                : "",
            label,
            `\\end{${kind}}`,
          ].join("\n");
        }
        case "link":
          if (!str) break;
          return last && last !== first
            ? render(last) + " (" + escapeTex(str) + ")"
            : escapeTex(str);
        case "title":
          if (paper.title) return "";
          break;
        case "pagebreak":
          return "\\clearpage\n";
        case "linebreak":
          return "\\newline{}";
        case "v":
        case "h":
        case "line":
          return " ";
        case "strong":
        case "emph":
        case "footnote":
          if (last)
            return (
              "\\" +
              (name === "strong" ? "textbf" : name) +
              "{" +
              render(last) +
              "}"
            );
          break;
        case "align":
        case "block":
        case "box":
        case "text":
        case "pad":
        case "center":
          if (last) return render(last);
          break;
      }
      return literal(n);
    }
    function sequence(n: SyntaxNode): string {
      const nodes = children(n);
      let result = "";
      let list = "";
      for (let i = 0; i < nodes.length; i++) {
        const child = nodes[i]!;
        const kind =
          child.name === "ListItem"
            ? "itemize"
            : child.name === "EnumItem"
              ? "enumerate"
              : "";
        if (list && list !== kind && !whitespace.has(child.name)) {
          result += "\n\\end{" + list + "}\n";
          list = "";
        }
        if (kind && !list) {
          list = kind;
          result += "\n\\begin{" + list + "}\n";
        }
        let next = i + 1;
        if (nodes[next]?.name === "Space") next++;
        const target = nodes[next];
        if (
          target?.name === "Label" &&
          (child.name === "Equation" ||
            (child.name === "FuncCall" && raw(child.firstChild!) === "figure"))
        ) {
          result += render(child, render(target));
          i = next;
        } else result += render(child);
      }
      return result + (list ? "\n\\end{" + list + "}\n" : "");
    }
    function render(n: SyntaxNode, attached = ""): string {
      const text = raw(n);
      const content = () =>
        n.getChild("Markup") ? render(n.getChild("Markup")!) : "";
      switch (n.name) {
        case "Typst":
        case "Markup":
          return sequence(n);
        case "LineComment":
        case "BlockComment":
        case "Hash":
        case "Semicolon":
          return "";
        case "ModuleImport":
          warn("Imports and style definitions are not evaluated.");
          return "";
        case "LetBinding":
          warn("Local definitions are not evaluated.");
          return "";
        case "ModuleInclude": {
          const str = n.getChild("Str");
          return str
            ? renderFile(resolve(path, stringValue(raw(str))))
            : literal(n);
        }
        case "SetRule":
          if (
            n.getChild("Ident") &&
            raw(n.getChild("Ident")!) === "document" &&
            n.getChild("Args")
          )
            metadata(n.getChild("Args")!);
          return "";
        case "ShowRule": {
          const fn = n.getChild("FuncCall");
          if (fn && raw(fn.firstChild!).endsWith(".with"))
            metadata(fn.lastChild!);
          else warn("Custom show rules are omitted.");
          return "";
        }
        case "ContentBlock":
          return content();
        case "Str":
          return escapeTex(stringValue(text));
        case "Array":
          return positional(n)
            .map((value) => render(value))
            .join(", ");
        case "Heading": {
          const level = raw(n.firstChild!).length;
          const command =
            [
              "section",
              "subsection",
              "subsubsection",
              "paragraph",
              "subparagraph",
            ][level - 1] ?? "subparagraph";
          return "\\" + command + "{" + content() + "}";
        }
        case "Emph":
        case "Strong":
          return (
            (n.name === "Emph" ? "\\emph" : "\\textbf") + "{" + content() + "}"
          );
        case "Raw":
          return (
            "\\texttt{" +
            escapeTex(n.getChildren("Text").map(raw).join(" ")) +
            "}"
          );
        case "ListItem":
        case "EnumItem":
          return "\\item " + content();
        case "Equation": {
          return equation(n, source, warn, attached);
        }
        case "FuncCall":
          return call(n, attached);
        case "Label":
          return keyPattern.test(text.slice(1, -1))
            ? "\\label{" + text.slice(1, -1) + "}"
            : literal(n);
        case "Ref": {
          const key = raw(n.firstChild!).slice(1);
          return reference(n, key, !labels.has(key));
        }
        case "Linebreak":
          return "\\newline{}";
        case "Escape":
          return escapeTex(text.slice(1));
        case "Shorthand":
          return text === "~" ? "~" : escapeTex(text);
        case "Space":
        case "Parbreak":
        case "SmartQuote":
        case "Link":
        case "Text":
          return escapeTex(text);
        default:
          return literal(n);
      }
    }
    return render(trees.get(path)!);
  }
  paper.body = renderFile(main.path).trim();
  if (!paper.body)
    throw new Error("The main file has no manuscript body to export.");
  if (!paper.title)
    warn(
      "Add a manuscript title in the template or set document(title: …) in Typst.",
    );
  if (!paper.author) warn("Check the author details before submission.");
  if (citations.size && !bibs.size)
    warn(
      'Citations need a BibTeX file. Add #bibliography("references.bib") or supply it in your template.',
    );
  return { paper, assets: [...assets.values()], bibs: [...bibs.values()] };
}
