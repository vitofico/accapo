import { svgPageLayout } from "../export-raster.js";

// Profiling and the isolated fragment experiment are opt-in. The default stays
// on whole-document sanitization until browser timing and parity are verified.
const trial =
  typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("proofProfile")
    : null;
export const profileEnabled = trial === "baseline" || trial === "fragments";
export function profileProof<T>(name: string, fn: () => T): T {
  if (!profileEnabled) return fn();
  const start = performance.now();
  try {
    return fn();
  } finally {
    performance.clearMeasures("proof-" + name);
    performance.measure("proof-" + name, { start });
  }
}

export function createPageSanitizer(
  sanitize: (svg: string) => string,
  enabled = trial === "fragments",
) {
  let prelude = "";
  let cache = new Map<string, string>();
  return (svg: string) => {
    const full = () => {
      prelude = "";
      cache.clear();
      return sanitize(svg);
    };
    if (
      !enabled ||
      svg.length > 16 * 1024 * 1024 ||
      !svg.startsWith("<svg ") ||
      !svg.endsWith("</svg>")
    )
      return full();
    const open = svg.slice(0, svg.indexOf(">") + 1);
    const { groups, shared } = svgPageLayout(svg);
    const header = open + shared;
    if (
      groups.length < 2 ||
      groups.length > 500 ||
      groups.reduce((n, g) => n + g.markup.length, header.length + 6) !==
        svg.length
    )
      return full();
    if (header !== prelude) cache.clear();
    const cleanHeader = sanitize(header + "</svg>");
    if (!cleanHeader.startsWith("<svg ") || !cleanHeader.endsWith("</svg>"))
      return full();
    const next = new Map<string, string>();
    const result = [cleanHeader.slice(0, -6)];
    for (const { markup } of groups) {
      if (!markup.trimEnd().endsWith("</g>") || /<\/?svg\b/i.test(markup))
        return full();
      let clean = cache.get(markup);
      if (clean === undefined) {
        const page = sanitize("<svg>" + markup + "</svg>");
        if (
          !page.startsWith('<svg><g class="typst-page"') ||
          !page.endsWith("</svg>")
        )
          return full();
        clean = page.slice(5, -6);
      }
      result.push(clean);
      next.set(markup, clean);
    }
    prelude = header;
    cache = next;
    return result.join("") + "</svg>";
  };
}
