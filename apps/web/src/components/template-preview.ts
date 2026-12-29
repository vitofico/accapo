import type { ProjectTemplate } from "../templates/index.js";

export function templateCategory(template: ProjectTemplate): string {
  if (["article", "report", "journal-layouts"].includes(template.id))
    return "Reports and research";
  if (["letter", "cv"].includes(template.id)) return "Personal";
  if (["meeting-notes", "problem-set"].includes(template.id))
    return "Work and study";
  return "Getting started";
}
export function templatePaper(template: ProjectTemplate): string {
  for (const file of template.files) {
    const paper = /paper:\s*"([^"]+)"/.exec(file.text)?.[1];
    if (paper) return paper.toUpperCase();
  }
  return "Template-defined paper";
}
/** The letter and the CV print no document title: `title:` in the CV is the person's job. */
export function printsDocumentTitle(template: ProjectTemplate): boolean {
  return !["letter", "cv"].includes(template.id);
}
export function personalizeTemplate(
  template: ProjectTemplate,
  title: string,
  author: string,
  clean = false,
): ProjectTemplate {
  if (!template.files.length) return template;
  const heading = JSON.stringify(title.trim() || template.name);
  const byline = JSON.stringify(author.trim());
  if (clean && ["report", "article"].includes(template.id)) {
    const sections = template.id === "report"
      ? ["Summary", "Findings", "Recommendations"]
      : ["Introduction", "Methods", "Results", "Discussion"];
    const text = [
      '#set page(paper: "a4", numbering: "1")',
      "#set document(title: " + heading + ", author: " + byline + ")",
      "#align(center, text(size: 20pt, weight: \"bold\", " + heading + "))",
      "#align(center, " + byline + ")",
      "// Write below a heading. Lines starting with // stay out of the PDF.",
      ...sections.map(name => "= " + name + "\n// Add your " + name.toLowerCase() + " here.\n"),
    ].join("\n");
    return { ...template, id: template.id + "-outline", name: title.trim() || template.name,
      files: [{ path: template.main, text }] };
  }
  if (!title.trim() && !author.trim()) return template;
  const files = template.files.map((file) => {
    if (file.path !== template.main) return file;
    let text = file.text;
    if (template.id === "journal-layouts") {
      // Keep the seed identity for the same-origin font loader.
      text = text.replace("title: [Shifting heat pump demand with thermal mass]", () => "title: [#text(" + heading + ")]")
        .replace('authors: "Accapo demonstration"', () => "authors: " + byline);
      return { ...file, text };
    }
    if (title.trim() && printsDocumentTitle(template)) {
      if (template.id === "report")
        text = text.replace(
          "[Throughput of the Galley Pipeline]",
          () => `[#text(${JSON.stringify(title.trim())})]`,
        );
      else
        text = text.replace(
          /\btitle:\s*"(?:\\.|[^"\\])*"/,
          () => `title: ${JSON.stringify(title.trim())}`,
        );
    }
    if (author.trim()) {
      if (template.id === "report")
        text = text.replace(
          "[Performance Working Group]",
          () => `[#text(${JSON.stringify(author.trim())})]`,
        );
      else {
        const key =
          template.id === "letter" || template.id === "cv"
            ? "name"
            : template.id === "meeting-notes"
              ? "facilitator"
              : "author";
        text = text.replace(
          new RegExp(`\\b${key}:\\s*"(?:\\\\.|[^"\\\\])*"`),
          () => `${key}: ${JSON.stringify(author.trim())}`,
        );
      }
    }
    text = `#set document(title: ${JSON.stringify(title.trim() || template.name)}, author: ${JSON.stringify(author.trim())})\n${text}`;
    return { ...file, text };
  });
  return {
    ...template,
    id: template.id === "journal-layouts" ? template.id : `${template.id}-personalized`,
    name: title.trim() || template.name,
    files,
  };
}

export function universeTemplate(
  reference: string,
  entry: string,
  body: string,
): ProjectTemplate {
  const match = /^@preview\/([a-z][a-z0-9-]*):(\d+\.\d+\.\d+)$/.exec(
    reference.trim(),
  );
  if (!match)
    throw new Error(
      "Use an exact reference such as @preview/package-name:1.2.3.",
    );
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(entry))
    throw new Error(
      "Enter the template function named in the package documentation.",
    );
  if (body.length > 200_000) throw new Error("Template source exceeds 200 KB.");
  return {
    id: `universe-${match[1]}-${match[2]}`,
    name: `${match[1]} ${match[2]}`,
    description: reference.trim(),
    requiresPackages: true,
    main: "/main.typ",
    files: [
      {
        path: "/main.typ",
        text: `#import ${JSON.stringify(reference.trim())}: ${entry}\n${body}`,
      },
    ],
  };
}
