export const journals = {
  IEEEtran: {
    name: "IEEE Transactions",
    options: "journal",
    style: "IEEEtran",
  },
  elsarticle: {
    name: "Elsevier",
    options: "preprint,12pt",
    style: "elsarticle-num",
  },
  "revtex4-2": {
    name: "APS · Physical Review Letters",
    options: "aps,prl,preprint,groupedaddress",
    style: "",
  },
};

export type Journal = keyof typeof journals;
export type Manuscript = {
  title: string;
  author: string;
  affiliation: string;
  abstract: string;
  body: string;
  bibliography: string[];
};

export function journalTemplate(journal: Journal) {
  return `\\documentclass[${journals[journal].options}]{${journal}}
\\begin{document}
\\end{document}
`;
}

function article(journal: Journal, paper: Manuscript) {
  const title = `\\title{${paper.title}}`;
  const author = `\\author{${paper.author}}`;
  const affiliation =
    paper.affiliation && `\\affiliation{${paper.affiliation}}`;
  const abstract =
    paper.abstract && `\\begin{abstract}\n${paper.abstract}\n\\end{abstract}`;
  switch (journal) {
    case "IEEEtran":
      return [
        title,
        `\\author{${paper.author}${paper.affiliation ? `\\thanks{${paper.affiliation}}` : ""}}`,
        "\\maketitle",
        abstract,
      ];
    case "elsarticle":
      return [
        "\\begin{frontmatter}",
        title,
        author,
        paper.affiliation && `\\address{${paper.affiliation}}`,
        abstract,
        "\\end{frontmatter}",
      ];
    case "revtex4-2":
      return [title, author, affiliation, abstract, "\\maketitle"];
  }
}

// Skip escaped characters and comments, including trailing comments containing
// example markers. Replacement is single pass even when a value contains braces.
const tokens =
  /\\[^\n]|%[^\n]*|\{\{(title|author|abstract|affiliation|body|bibliography)\}\}/g;
function fields(text: string) {
  return Array.from(text.matchAll(tokens), (match) => match[1]).filter(Boolean);
}

// Match active lines only. Publisher examples often contain commented alternatives.
export function fillTemplate(
  template: string,
  paper: Manuscript,
  warn: (note: string) => void,
  preset = false,
) {
  const start = /^([ \t]*)\\begin\{document\}/m.exec(template);
  const end = /^[ \t]*\\end\{document\}/m.exec(template);
  const cls = /^[ \t]*\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/m.exec(
    template,
  );
  if (
    !start ||
    !end ||
    !cls ||
    cls.index > start.index ||
    end.index < start.index
  )
    throw new Error(
      "Provide a complete .tex file with documentclass, begin{document} and end{document} on separate lines.",
    );
  const name = cls[1]!;
  const journal = Object.hasOwn(journals, name) ? (name as Journal) : undefined;
  const before = template.slice(0, start.index);
  let body = template.slice(start.index + start[0].length, end.index);
  const after = template.slice(end.index);

  const bodyFields = fields(body);
  const markers = bodyFields.filter((key) => key === "body").length;
  const outside = fields(before + after);
  if (outside.includes("body") || outside.includes("bibliography"))
    throw new Error("Place {{body}} and {{bibliography}} inside the document.");
  const automatic = markers === 0;
  let front = "";
  if (automatic && journal) {
    if (!preset)
      warn(
        `Using the ${name} preamble. The entire example between begin and end of document will be replaced. Check the preamble for sample details.`,
      );
    front = article(journal, paper).filter(Boolean).join("\n");
    body = "\n{{body}}\n";
  } else if (markers !== 1) {
    throw new Error(
      "Place exactly one {{body}} marker inside the document where the manuscript should go.",
    );
  }
  const style = journal ? journals[journal].style : "plain";
  const bibliography = paper.bibliography.length
    ? [
        style && `\\bibliographystyle{${style}}`,
        `\\bibliography{${paper.bibliography.join(",")}}`,
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const parts = {
    ...paper,
    bibliography,
    body: [
      front,
      paper.body,
      !automatic && bodyFields.includes("bibliography") ? "" : bibliography,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
  if (!automatic) {
    for (const key of ["title", "author", "affiliation", "abstract"] as const) {
      if (paper[key] && !bodyFields.includes(key) && !outside.includes(key))
        warn(
          `The template has no {{${key}}} marker. Check the ${key} in main.tex.`,
        );
    }
  }
  let remaining = 32 * 1024 * 1024;
  return (
    before +
    "\\usepackage{amsmath,amssymb,graphicx}\n" +
    start[0] +
    body +
    after
  ).replace(tokens, (token, key: keyof typeof parts | undefined) => {
    if (!key) return token;
    remaining -= parts[key].length;
    if (remaining < 0) throw new Error("Expanded LaTeX template is too large.");
    return parts[key];
  });
}
