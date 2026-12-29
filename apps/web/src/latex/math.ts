import type { SyntaxNode } from "@lezer/common";

export function children(node: SyntaxNode) {
  const nodes: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling)
    nodes.push(child);
  return nodes;
}

const escapes: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};
export function escapeTex(text: string) {
  return text.replace(/[\\{}$%&#_^~]/g, (c) => escapes[c] ?? "\\" + c);
}

const commands = new Set(
  "alpha beta gamma delta epsilon varepsilon zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega sin cos tan cot arcsin arccos arctan exp log ln lim min max sup inf sum prod int in notin subset subseteq approx equiv times cdot div pm mp partial nabla forall exists quad qquad dots ldots cdots to".split(
    " ",
  ),
);
const symbols = new Map(
  Object.entries({
    "<=": "\\le",
    ">=": "\\ge",
    "!=": "\\ne",
    "->": "\\to",
    "=>": "\\Rightarrow",
    "<->": "\\leftrightarrow",
    "+-": "\\pm",
    oo: "\\infty",
    infinity: "\\infty",
    "dot.op": "\\cdot",
    "dots.h": "\\dots",
    "≤": "\\le",
    "≥": "\\ge",
    "×": "\\times",
    "−": "-",
    RR: "\\mathbb{R}",
    NN: "\\mathbb{N}",
    CC: "\\mathbb{C}",
    ZZ: "\\mathbb{Z}",
    QQ: "\\mathbb{Q}",
  }),
);

/** Translate a bounded set of math nodes. Never interpolate arbitrary commands. */
export function equation(
  node: SyntaxNode,
  source: string,
  warn: (note: string) => void,
  label: string,
) {
  const raw = (n: SyntaxNode) => source.slice(n.from, n.to);
  function math(n: SyntaxNode): string {
    const s = raw(n);
    const parts = children(n);
    const args = parts.filter(
      (p) =>
        !["Space", "LeftParen", "RightParen", "Comma", "Slash"].includes(
          p.name,
        ),
    );
    switch (n.name) {
      case "Math":
      case "MathDelimited":
        return parts.map(math).join("");
      case "MathFrac":
        return `\\frac{${math(args[0]!)}}{${math(args[1]!)}}`;
      case "MathAttach":
        return parts
          .map((p) =>
            p.name === "Underscore"
              ? "_"
              : p.name === "Hat"
                ? "^"
                : p.name === "MathPrimes"
                  ? "'".repeat(p.to - p.from)
                  : `{${math(p)}}`,
          )
          .join("");
      case "MathCall": {
        const name = raw(parts[0]!);
        const values = children(parts[1]!)
          .filter(
            (p) =>
              !["LeftParen", "RightParen", "Space", "Comma"].includes(p.name),
          )
          .map(math);
        if (name === "frac" && values.length === 2)
          return `\\frac{${values[0]}}{${values[1]}}`;
        if (
          ["sqrt", "hat", "bar", "vec", "abs", "bold"].includes(name) &&
          values.length === 1
        )
          return name === "abs"
            ? `|${values[0]}|`
            : `\\${name === "bold" ? "mathbf" : name}{${values[0]}}`;
        return math(parts[0]!) + "(" + values.join(", ") + ")";
      }
      case "LeftParen":
      case "RightParen":
        return "";
      case "Str":
        return `\\text{${escapeTex(s.slice(1, -1))}}`;
      case "Space":
        return " ";
      case "Escape":
        return escapeTex(s.slice(1));
      case "MathText":
      case "MathIdent":
      case "MathShorthand":
      case "MathFieldAccess":
        if (commands.has(s)) return "\\" + s + " ";
        if (symbols.has(s)) return symbols.get(s) + " ";
        if (
          /^[a-zA-Z0-9.,+*/=()|:;!?<>[\] -]+$/.test(s) &&
          n.name !== "MathIdent" &&
          n.name !== "MathFieldAccess"
        )
          return s;
    }
    throw new Error("Unsupported math");
  }
  try {
    const inner = math(node.getChild("Math")!);
    if (label) return `\\begin{equation}\n${inner}\n${label}\n\\end{equation}`;
    return /^\$\s/.test(raw(node)) ? `\\[\n${inner}\n\\]` : "$" + inner + "$";
  } catch {
    warn(
      "Check the equation exported as literal text: " + raw(node).slice(0, 70),
    );
    return "\\texttt{" + escapeTex(raw(node)) + "}";
  }
}
