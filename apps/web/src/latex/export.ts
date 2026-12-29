import type { ProjectSnapshot } from "@galley/collab";
import { convertProject } from "./manuscript.js";
import { fillTemplate, journalTemplate, type Journal } from "./template.js";

export type ExportRequest = {
  snapshot: ProjectSnapshot;
  template: { journal: Journal } | { tex: string };
};

export function prepareLatex({ snapshot, template }: ExportRequest) {
  const warnings = new Set<string>();
  const warn = (note: string) => {
    if (warnings.size < 50) warnings.add(note);
    else
      warnings.add(
        "Further conversion notes omitted. Check the entire source.",
      );
  };
  const { paper, assets, bibs } = convertProject(snapshot, warn);
  const preset = "journal" in template;
  const tex = fillTemplate(
    preset ? journalTemplate(template.journal) : template.tex,
    paper,
    warn,
    preset,
  );
  return { tex, assets, bibs, warnings: [...warnings] };
}
export type Prepared = ReturnType<typeof prepareLatex>;
