import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIR = join(__dirname, "components");

// Brand-family hexes that MUST NOT appear hardcoded in component CSS — they
// break a skin swap. Allowed only in styles.css/theme.css (the token layer).
// Covers the Golden Ochre, Studio, Plum Press and Aegean accents.
const FORBIDDEN = /#(d5a13e|805817|795116|efe2c8|e6b75e|3d3220|f0510e|ab411c|ad4b00|ff6a3d|ff9170|fdeae0|853b91|773183|60236d|ebd8f2|dfa6f2|efcaff|482852|25578a|143f68|dceaf5|9ac7e8|d9eeff|21496b|a43f33|f9e0d9|f2a38e|63362a)\b/i;

const CSS_FILES = readdirSync(DIR).filter((n) => n.endsWith(".css"));

describe("skin discipline: no brand literals in component CSS", () => {
  // Guard against a vacuous pass if the directory is ever renamed/emptied.
  it("scans a non-empty set of component stylesheets", () => {
    expect(CSS_FILES.length).toBeGreaterThan(0);
  });

  for (const f of CSS_FILES) {
    it(`${f} uses tokens, not brand hexes`, () => {
      const css = readFileSync(join(DIR, f), "utf8");
      const hit = css.match(FORBIDDEN);
      expect(hit, `found ${hit?.[0]} in ${f} — use var(--accent…) instead`).toBeNull();
    });
  }
});

describe("design tokens: a name that exists nowhere silently ignores the theme", () => {
  const defined = new Set(
    ["styles.css", "theme.css"].flatMap((f) =>
      [...readFileSync(join(__dirname, f), "utf8").matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]),
    ),
  );
  for (const f of ["rail-and-pills.css", "document-workbench.css", "hosted-runs.css"]) {
    it(`${f} uses only tokens the theme defines`, () => {
      const css = readFileSync(join(DIR, f), "utf8");
      const used = [...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
      const local = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
      expect(used.filter((name) => !defined.has(name) && !local.has(name))).toEqual([]);
    });
  }
});
