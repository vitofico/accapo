import { describe, expect, it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import { maintenanceSuggestions } from "./organization-maintenance.js";
import { organizeProject } from "./organization.js";

const rules = {
  naming: "preserve",
  preset: "structured",
  sectionLines: 3,
  figures: "/assets/figures",
  sections: "/chapters",
  references: "/refs",
} as const;
const none = { moves: [], sections: [] };
const main = "/main.typ";
function project(
  text: string,
  extra: Record<string, string> = {},
  assets: string[] = [],
): ProjectInput {
  return {
    kind: "project",
    main,
    files: Object.entries({ [main]: text, ...extra }).map(([path, text]) => ({
      path,
      text,
    })),
    binaryFiles: assets.map((path) => ({ path, bytes: new Uint8Array() })),
  };
}

describe("workspace maintenance", () => {
  it("files loose chapters, named bibliographies and figures without touching styles, data or nested files", () => {
    const input = project(
      '#include "First Draft.typ"\n#bibliography("sources.yaml")',
      {
        "/First Draft.typ": '= First\n#image("plot.png")',
        "/refs.bib": "",
        "/sources.yaml": "",
        "/data.yml": "",
        "/helpers.typ": "#let x = 1",
        "/styles.typ": "= Styles",
        "/.galley/private.typ": "= Private",
        "/old/x.typ": "= Preface",
        "/style-guide.typ": "= Templates",
        "/.local.typ": "= Hidden",
        "/example.typ": "```\n= Raw\n```",
      },
      [
        "/plot.png",
        "/photos/other.jpg",
        "/Title.WEBP",
        "/free.otf",
        "/.galley/private.svg",
      ],
    );
    const original = structuredClone(input);
    const plan = maintenanceSuggestions(input, rules);
    expect(input).toEqual(original);
    expect(plan).toEqual({
      moves: [
        { from: "/First Draft.typ", to: "/chapters/First Draft.typ" },
        { from: "/Title.WEBP", to: "/assets/figures/Title.WEBP" },
        { from: "/plot.png", to: "/assets/figures/plot.png" },
        { from: "/refs.bib", to: "/refs/refs.bib" },
        { from: "/sources.yaml", to: "/refs/sources.yaml" },
      ],
      sections: [],
    });
    const after = organizeProject(input, plan);
    expect(after.files[0]?.text).toBe(
      '#include "chapters/First Draft.typ"\n#bibliography("refs/sources.yaml")',
    );
    expect(after.files[1]?.text).toContain(
      '#image("../assets/figures/plot.png")',
    );
    expect(maintenanceSuggestions(after, rules)).toEqual(none);
  });

  it.each(["kebab", "snake"] as const)(
    "applies %s naming to direct children and new files",
    (naming) => {
      const input = project(
        "",
        {
          "/chapters/HTTPData.typ": "= Data",
          "/refs/Title.bib": "",
          "/chapters/raw/Extra Info.typ": "",
        },
        ["/assets/figures/Plot (2).svg", "/Résumé Chart.jpg"],
      );
      const sep = naming === "kebab" ? "-" : "_";
      const plan = maintenanceSuggestions(input, { ...rules, naming });
      expect(plan.moves.map((m) => m.to)).toEqual([
        "/assets/figures/résumé" + sep + "chart.jpg",
        "/assets/figures/plot" + sep + "2.svg",
        "/chapters/http" + sep + "data.typ",
      ]);
      expect(
        maintenanceSuggestions(organizeProject(input, plan), {
          ...rules,
          naming,
        }),
      ).toEqual(none);
    },
  );

  it("assigns deterministic suffixes without reusing files or blocking folders", () => {
    const input = project(
      "= Plot <p>\nLorem\nIpsum\n= End\nShort",
      {
        "/Plot.typ": "= Hi",
        "/chapters/plot.typ": "",
        "/chapters/plot-2.typ/other.typ": "",
      },
      ["/Image 1.png", "/Image_1.png"],
    );
    const prefs = { ...rules, naming: "kebab" } as const;
    const plan = maintenanceSuggestions(input, prefs);
    expect(plan.moves.map((m) => m.to)).toEqual([
      "/assets/figures/image-1.png",
      "/assets/figures/image-1-2.png",
      "/chapters/plot-3.typ",
    ]);
    expect(plan.sections[0]?.to).toBe("/chapters/plot-4.typ");
    expect(
      maintenanceSuggestions(
        {
          ...input,
          files: input.files.slice().reverse(),
          binaryFiles: input.binaryFiles!.slice().reverse(),
        },
        prefs,
      ),
    ).toEqual(plan);
    expect(maintenanceSuggestions(organizeProject(input, plan), prefs)).toEqual(
      none,
    );
  });

  it("extracts only large unique top-level main sections and never in Minimal", () => {
    const input = project(
      "= A\r\nOne\r\n\r\n= Detailed Results <result>\r\n== Part\r\nBody\r\n= Same\r\nOne\r\nTwo\r\n= Same\r\nThree\r\nFour",
      {
        "/chapters/other.typ": "= A\nOne\nTwo\n= B\nOther",
      },
    );
    const prefs = { ...rules, naming: "snake" } as const;
    const plan = maintenanceSuggestions(input, prefs);
    expect(plan.sections).toEqual([
      {
        from: main,
        heading: "= Detailed Results <result>",
        to: "/chapters/detailed_results.typ",
      },
    ]);
    expect(
      maintenanceSuggestions(input, { ...prefs, preset: "minimal" }),
    ).toEqual(none);
    expect(maintenanceSuggestions(organizeProject(input, plan), prefs)).toEqual(
      none,
    );
  });

  it("keeps heading comments out of generated filenames without losing source", () => {
    const heading = "= Results <data> // private reviewer note";
    const input = project(heading + "\nOne\nTwo\n= Next");
    const plan = maintenanceSuggestions(input, rules);
    expect(plan.sections).toEqual([
      { from: main, heading, to: "/chapters/Results.typ" },
    ]);
    expect(organizeProject(input, plan).files.at(-1)?.text).toContain(heading);
  });

  it("recognizes a new chapter after an included one, without repeatedly wrapping it", () => {
    const input = project(
      '#include "chapters/a.typ"\n= New Chapter\nOne\nTwo',
      { "/chapters/a.typ": "= A" },
    );
    const plan = maintenanceSuggestions(input, rules);
    expect(plan.sections).toEqual([
      { from: main, heading: "= New Chapter", to: "/chapters/New Chapter.typ" },
    ]);
    expect(maintenanceSuggestions(organizeProject(input, plan), rules)).toEqual(
      none,
    );
  });

  it.each([
    "= Only\nOne\nTwo",
    '// #include "chapters/a.typ"\n= Only\nOne\nTwo',
    '= First\n#include "chapters/a.typ"\n#include "chapters/a.typ"\n= Next',
    "= A\n// comment\n// comment\n= End",
  ])("avoids one-heading and wrapper churn", (text) => {
    expect(
      maintenanceSuggestions(
        project(text, { "/chapters/a.typ": "= A" }),
        rules,
      ),
    ).toEqual(none);
  });

  it("skips invalid or blocked destinations", () => {
    const input = project(
      "= A\nOne\nTwo\n= B",
      { "/assets": "", "/sources.yml": "" },
      ["/img.png"],
    );
    expect(
      maintenanceSuggestions(input, {
        ...rules,
        sections: "/../danger",
        references: "/.galley",
      }),
    ).toEqual(none);
  });

  it("does not suggest an unapplicable plan for ambiguous paths", () => {
    const input = project("", { "/image.png": "" }, ["/Image.png"]);
    expect(maintenanceSuggestions(input, rules)).toEqual(none);
  });

  it("caps moves and sections together", () => {
    const input = project(
      "= First\na\nb\n= Second\nc\nd",
      {},
      Array.from({ length: 31 }, (_, i) => "/" + i + ".png"),
    );
    const plan = maintenanceSuggestions(input, rules);
    expect(plan.moves.length).toBe(31);
    expect(plan.sections).toHaveLength(1);
    expect(
      maintenanceSuggestions(organizeProject(input, plan), rules).sections[0]
        ?.heading,
    ).toBe("= Second");
  });
});
