import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProjectInput } from "@galley/shared";
import {
  organizeProject,
  type OrganizationSuggestion,
} from "./organization.js";
import { verifyOrganizationSource } from "./organization-integrity.js";

// Build both documents from the same logical sections. The oracle never
// scans Typst, slices source offsets, or calls the organizer's path helpers.
function example(seed: number) {
  let state = seed;
  function pick<T>(...values: T[]): T {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return values[Math.floor((state / 2 ** 32) * values.length)]!;
  }
  const plan: OrganizationSuggestion = { moves: [], sections: [] };
  const onlyExtract = seed % 8 === 0;
  const onlyMove = seed % 8 === 1;
  function move(from: string, to: string, required = false) {
    if (onlyExtract || (!required && pick(true, false))) return from;
    plan.moves.push({ from, to });
    return to;
  }

  const main = "/main.typ";
  const draft = "/old/draft.typ";
  const helperPath = "/helpers.typ";
  const image = "/plot.png";
  const data = "/data.csv";
  const chapter = move(draft, pick("/chapter.typ", "/book/稿/chapter.typ"));
  const library = move(helperPath, "/lib/tools.typ");
  const asset = move(image, `/figures/图 ${seed}.png`, onlyMove);
  const table = move(data, "/tables/results.csv");
  const before = project(draft, helperPath, image, data);
  const expected = project(chapter, library, asset, table);
  function project(
    source: string,
    helper: string,
    png: string,
    csv: string,
  ): ProjectInput {
    return {
      kind: "project",
      main,
      files: [
        { path: main, text: `#include "${source.slice(1)}"\n` },
        {
          path: source,
          text: `#import "${helper}"${helper === helperPath ? "" : " as helpers"}\r\n`,
        },
        { path: helper, text: "#let x = 5" },
        { path: csv, text: `値,é\r\n${seed},e\u0301\r\n` },
        {
          path: "/inactive.typ",
          text: `// 🔒 ${seed}\n#if false [#image("${png}")]`,
        },
        { path: "/.galley/instructions", text: '#include "old/draft.typ"' },
      ],
      binaryFiles: [
        { path: png, bytes: Uint8Array.of(0, seed, seed >>> 8, 255) },
        { path: "/unused.bin", bytes: Uint8Array.of(128, 0) },
      ],
    };
  }

  const count = pick(1, 2, 3, 4, 5);
  for (let index = 0; index < count; index++) {
    const heading = `= ${pick("Résumé", "東京", "e\u0301", "🪐")} ${seed}-${index}`;
    const eol = pick("\n", "\r\n");
    const end = index === count - 1 && pick(true, false) ? "" : eol;
    const extract =
      !onlyMove &&
      (pick(true, false) ||
        (index === count - 1 && !plan.moves.length && !plan.sections.length));
    const destination = extract
      ? `/${pick("parts", "book/稿", "parts/α/子")}/section-${index}.typ`
      : chapter;
    const hidden = pick(
      '/* nested /* #image("/plot.png") */\n= Comment\n*/',
      '```typst\n= Example\n#include "draft.typ"\n```',
      "#block[\n= Nested\n]",
      '// #image("../plot.png")',
    );
    const absolute = pick(true, false);
    function section(path: string, png: string, csv: string) {
      const dir = posix.dirname(path);
      return (
        [
          heading,
          hidden.replaceAll("\n", eol),
          "== Detail",
          `#figure(image("${absolute ? png : posix.relative(dir, png)}"))`,
          `#let values = csv("${posix.relative(dir, csv)}")`,
          `// 🐋 ${seed}.${index} \t`,
        ].join(eol) + end
      );
    }

    before.files[1]!.text += section(draft, image, data);
    const text = section(destination, asset, table);
    if (extract) {
      plan.sections.push({ from: draft, heading, to: destination });
      expected.files.push({ path: destination, text });
      expected.files[1]!.text += `#include "${posix.relative(posix.dirname(chapter), destination)}"${end}`;
    } else {
      expected.files[1]!.text += text;
    }
  }
  if (pick(true, false)) plan.sections.reverse();
  return { before, plan, expected };
}

describe("workspace source integrity", () => {
  for (let batch = 0; batch < 8; batch++) {
    it(`preserves complete projects for seeds ${batch * 256}–${batch * 256 + 255}`, () => {
      for (let seed = batch * 256; seed < (batch + 1) * 256; seed++) {
        const { before, plan, expected } = example(seed);
        const snapshot = structuredClone(before);
        try {
          const after = organizeProject(before, plan);
          verifyOrganizationSource(before, after, plan);
          expect(after).toEqual(expected);
          expect(before).toEqual(snapshot);
        } catch (cause) {
          throw new Error(`Reproduce with example(${seed})`, { cause });
        }
      }
    });
  }

  it("distinguishes equivalent path spellings from identical literals in prose", () => {
    const calls = (a: string, b: string) =>
      [
        '// #read("./notes.txt")',
        `#read("${a}")`,
        '`#read("new.txt")`',
        `#read("${b}")`,
      ].join("\r\n");
    const before: ProjectInput = {
      kind: "project",
      main: "/main.typ",
      files: [
        { path: "/main.typ", text: calls("./notes.txt", "dir/../notes.txt") },
        { path: "/notes.txt", text: "unrendered notes" },
      ],
    };
    const plan = {
      moves: [{ from: "/notes.txt", to: "/new.txt" }],
      sections: [],
    };
    const after = organizeProject(before, plan);
    const main = after.files[0]!;
    expect(main.text).toBe(calls("new.txt", "new.txt"));
    verifyOrganizationSource(before, after, plan);

    // Keep the same number of occurrences while changing their positions.
    main.text = calls("./notes.txt", "new.txt").replace(
      "./notes.txt",
      "new.txt",
    );
    expect(() => verifyOrganizationSource(before, after, plan)).toThrow();
  });

  it("rejects an otherwise valid result when approval for an extraction is missing", () => {
    const { before, expected, plan } = example(29);
    plan.sections.pop();
    expect(() => verifyOrganizationSource(before, expected, plan)).toThrow();
  });

  // Seed 29 moves every file offered by the generator and extracts two
  // adjacent sections in reverse suggestion order. Corrupt only the result.
  const corruptions: Record<string, (after: ProjectInput) => void> = {
    "changed main": (p) => {
      p.main = "/chapter.typ";
    },
    "dropped inactive file": (p) => {
      p.files.splice(4, 1);
    },
    "changed reserved file": (p) => {
      p.files[5]!.text = "";
    },
    "missing asset": (p) => {
      p.binaryFiles!.pop();
    },
    "unplanned file": (p) => {
      p.files.push({ path: "/other.typ", text: "" });
    },
    "duplicate path": (p) => {
      p.files[4]!.path = p.main;
    },
    "changed alias": (p) => {
      p.files[1]!.text = p.files[1]!.text.replace(" as helpers", " as other");
    },
    "duplicate include": (p) => {
      p.files[1]!.text = p.files[1]!.text.replace("section-0", "section-1");
    },
    "redirected data read": (p) => {
      p.files[6]!.text = p.files[6]!.text.replace("results.csv", "other.csv");
    },
    "dropped comment": (p) => {
      p.files[6]!.text = p.files[6]!.text.replace(/\/\/ 🐋.*/, "");
    },
    "normalized line endings": (p) => {
      p.files[1]!.text = p.files[1]!.text.replaceAll("\r\n", "\n");
    },
    "normalized Unicode": (p) => {
      p.files[3]!.text = p.files[3]!.text.normalize();
    },
    "swapped section contents": (p) => {
      [p.files[6]!.text, p.files[7]!.text] = [
        p.files[7]!.text,
        p.files[6]!.text,
      ];
    },
  };
  it.each(Object.keys(corruptions))("rejects damage — %s", (key) => {
    const { before, expected, plan } = example(29);
    const damaged = structuredClone(expected);
    corruptions[key]!(damaged);
    expect(damaged).not.toEqual(expected);
    expect(() => verifyOrganizationSource(before, damaged, plan)).toThrow();
  });
});
