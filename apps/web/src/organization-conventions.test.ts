import { forgetLibraryEdits, libraryCacheKey } from "./library-activity.js";
import { describe, expect, it, vi } from "vitest";
import { conventionGroup } from "@galley/agent";
import {
  conventionError,
  conventionKey,
  defaultConventions,
  inferConventions,
  readConventions,
  saveConventions,
} from "./organization-conventions.js";

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  };
}

describe("organization conventions", () => {
  it("removes all owners' settings only for the permanently deleted project", () => {
    const keys = ["a", "b"].map((owner) =>
      conventionKey(libraryCacheKey("p/1", owner)),
    );
    const other = conventionKey(libraryCacheKey("p/10", "a"));
    const storage = Object.fromEntries(
      [...keys, other].map((key) => [key, "saved"]),
    );
    vi.stubGlobal("localStorage", {
      ...storage,
      removeItem: (key: string) => delete storage[key],
    });
    try {
      forgetLibraryEdits("p/1");
      expect(Object.keys(storage)).toEqual([other]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("only keeps approved preferences on this device for this project and owner", () => {
    const storage = memory();
    const owner = "project/local%3Aone";
    const other = "project/local%3Atwo";
    const value = {
      ...defaultConventions(),
      preset: "custom" as const,
      figures: "/Documentación/Imágenes",
    };
    const extra = {
      ...value,
      prompt: "Keep it short",
      source: "Private",
      from: "/secret.typ",
    };
    expect(conventionKey(owner)).toBe(
      "galley.organization.v1.project/local%3Aone",
    );
    expect(readConventions(owner, storage)).toBeNull();
    expect(saveConventions(owner, extra, storage)).toBe(true);
    expect(JSON.parse(storage.getItem(conventionKey(owner))!)).toEqual(value);
    expect(readConventions(owner, storage)).toEqual(value);
    expect(readConventions(other, storage)).toBeNull();
    expect(saveConventions(other, defaultConventions(), storage)).toBe(true);
    expect(saveConventions(owner, null, storage)).toBe(true);
    expect(storage.getItem(conventionKey(owner))).toBeNull();
    expect(readConventions(other, storage)).toEqual(defaultConventions());
  });

  it("does not enable conventions from malformed or partial local data", () => {
    const storage = memory();
    for (const raw of [
      "{",
      "null",
      "[]",
      "false",
      '{"sections":"/chapters"}',
      ...[
        { naming: "pascal" },
        { preset: "legacy" },
        { figures: null },
        { sectionLines: "22" },
        { prompt: "private" },
      ].map((override) =>
        JSON.stringify({ ...defaultConventions(), ...override }),
      ),
    ]) {
      storage.setItem(conventionKey("a"), raw);
      expect(readConventions("a", storage)).toBeNull();
    }
  });

  it("handles denied or exhausted storage", () => {
    const fail = () => {
      throw Error("Storage blocked");
    };
    const storage = { getItem: fail, setItem: fail, removeItem: fail };
    expect(readConventions("a", storage)).toBeNull();
    expect(saveConventions("a", defaultConventions(), storage)).toBe(false);
    expect(saveConventions("a", null, storage)).toBe(false);
  });

  it("validates the line threshold and all folders before replacing existing settings", () => {
    const storage = memory();
    const value = defaultConventions();
    expect(saveConventions("a", value, storage)).toBe(true);
    for (const sectionLines of [20, 2000])
      expect(conventionError({ ...value, sectionLines })).toBeNull();
    for (const sectionLines of [19, 20.5, 2001, NaN, Infinity])
      expect(conventionError({ ...value, sectionLines })).toMatch(/lines/);
    for (const folder of [
      "",
      "/",
      "no-slash",
      "/end/",
      "/a/..",
      "/a/.hidden",
      "/.galley",
      "/bad ",
      "/bad.",
      "/bad//name",
      "/" + "a".repeat(294),
    ]) {
      for (const group of ["sections", "figures", "references"]) {
        const invalid = { ...value, [group]: folder };
        expect(conventionError(invalid)).toContain(group);
        expect(saveConventions("a", invalid, storage)).toBe(false);
      }
    }
    expect(readConventions("a", storage)).toEqual(value);
  });
});

describe("inferConventions", () => {
  it("learns folder choices and naming without retaining filenames or headings", () => {
    const previous = {
      ...defaultConventions(),
      sectionLines: 60,
      preset: "academic" as const,
    };
    const next = inferConventions(
      {
        moves: [
          { from: "/image.jpg", to: "/assets/plots/plot-one.jpg" },
          { from: "/book.bib", to: "/citations/book.bib" },
          { from: "/theme.typ", to: "/styles/theme.typ" },
        ],
        sections: [
          {
            from: "/main.typ",
            heading: "= Study findings",
            to: "/papers/study-findings.typ",
          },
        ],
      },
      previous,
    );
    expect(next).toEqual({
      ...previous,
      figures: "/assets/plots",
      references: "/citations",
      sections: "/papers",
      naming: "kebab",
    });
    expect(previous.naming).toBe("preserve");
    expect(previous.sections).toBe("/sections");
  });

  it("recognizes chapters and bibliography YAML without mistaking other modules and data for them", () => {
    expect(conventionGroup("/art/chart.JPEG")).toBe("figures");
    expect(conventionGroup("/bibliography/config.yaml")).toBeNull();
    expect(conventionGroup("/assets/refs_old.yaml")).toBe("references");
    const previous = defaultConventions();
    const next = inferConventions(
      {
        moves: [
          { from: "/d.typ", to: "/src/chapters/first_chapter.typ" },
          { from: "/data.yaml", to: "/data/summary.yaml" },
          { from: "/theme.typ", to: "/styles/brand.typ" },
        ],
        sections: [],
      },
      previous,
    );
    expect(next).toEqual({
      ...previous,
      sections: "/src/chapters",
      naming: "snake",
    });
  });

  it("keeps earlier choices on absent, contradictory or ambiguous evidence", () => {
    const previous = {
      ...defaultConventions(),
      sections: "/parts",
      naming: "kebab" as const,
    };
    const moves = [
      { from: "/a.svg", to: "/assets/my_logo.svg" },
      { from: "/b.png", to: "/plots/my-plot.png" },
      { from: "/style.typ", to: "/styles/style.typ" },
      { from: "/lib/book.bib", to: "/book.bib" },
    ];
    expect(inferConventions({ moves, sections: [] }, previous)).toEqual(
      previous,
    );
    expect(
      inferConventions(
        {
          moves: [{ from: "/my_theme.typ", to: "/styles/my_theme.typ" }],
          sections: [],
        },
        previous,
      ),
    ).toEqual(previous);
  });
});
