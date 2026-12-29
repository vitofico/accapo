import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { displayCounts } from "./components/manuscript-count.js";
import { examples, lessonSource, mappedLesson } from "./authoring-lesson.js";
import { createKeydownHandler } from "./use-shortcuts.js";
import {
  ui,
  uiFill,
  uiLocale,
  interfaceLocale,
  nameCollator,
  projectLanguage,
  projectSearchKey,
  readerLanguage,
  statusCount,
} from "./ui-locale.js";

it("keeps English fallback strings, plural labels and language tags consistent", () => {
  expect(projectLanguage("en-US@posix")).toBe(uiLocale);
  expect(projectLanguage("tr-tr")).toBe("tr-TR");
  expect(interfaceLocale("it-IT")).toBe("it");
  expect(interfaceLocale("en-GB")).toBe("en");
  expect(interfaceLocale("sv-SE")).toBe("en");
  expect(ui("Projects", "it")).toBe("Progetti");
  expect(ui("Missing entry", "it")).toBe("Missing entry");
  expect(statusCount(1, "page", "it")).toBe("1 pagina");
  expect(statusCount(5, "page", "it")).toBe("5 pagine");
  expect(statusCount(1, "error", "en")).toBe("1 error");
  expect(statusCount(2, "error", "en")).toBe("2 errors");
});

it("translates every message the assistant panel and composer look up", () => {
  const source = ["AgentPanel", "AgentComposer", "SessionBar", "ProviderSettings",
    "ManagedProviderSettings", "HostedConnectorSettings", "McpSetup", "SharePopover"]
    .map((name) => readFileSync(new URL(`./components/${name}.tsx`, import.meta.url), "utf8"))
    .join("\n");
  const messages = Array.from(
    source.matchAll(/\b(?:ui\((?:\w+ \? "[^"]+" : )?|fallBack\(|explainFallback\(target, )"([^"]+)"/g),
    (match) => match[1]!,
  );
  expect(messages).toContain("saving the restore point took too long");
  expect(messages.filter((message) => ui(message, "it") === message)).toEqual([]);
});

it("translates every message of the library, its dialogs and the import review", () => {
  const source = ["LibraryApp", "DeskTools", "LibraryNavigation", "LibraryProjectAction",
    "ProjectImportPanel", "project-import-review", "TemplateShelf"]
    .map((name) => readFileSync(new URL(`./components/${name}.tsx`, import.meta.url), "utf8"))
    .join("\n");
  const messages = Array.from(
    source.matchAll(/\b(?:ui|uiFill|failure)\(\s*(?:[^"`;?]*\?\s*)?"([^"]+)"/g),
    (match) => match[1]!,
  );
  expect(messages).toContain("Moved to trash.");
  expect(messages.filter((message) => ui(message, "it") === message)).toEqual([]);
  expect(uiFill("Added {n} projects to {name}.", { n: 2, name: "{n} $&" }, "it"))
    .toBe("2 progetti aggiunti a {n} $&.");
});

it("normalizes pasted names and sorts in the reader's alphabet", () => {
  expect(projectSearchKey("CAFE\u0301")).toBe(projectSearchKey("Café"));
  expect(["z", "ä", "a", "å"].sort(nameCollator("sv").compare)).toEqual([
    "a",
    "z",
    "å",
    "ä",
  ]);
  expect(projectSearchKey("İSTANBUL", "tr")).toBe("istanbul");
  expect(["o", "n", "ñ"].sort(nameCollator("es").compare)).toEqual([
    "n",
    "ñ",
    "o",
  ]);
});

it.each([
  ["ja", "私は日本語を話します"],
  ["zh", "我们今天一起学习中文"],
])("offers segmented estimates for %s", (locale, text) => {
  expect(displayCounts(text, false, locale).words).toBe(1);
  expect(displayCounts(text, true, locale).words).toBeGreaterThan(1);
  expect(displayCounts(text, true, locale, null)).toEqual(
    displayCounts(text, false, locale),
  );
});

it("distinguishes code points from displayed characters", () => {
  const text = "e\u0301👩🏾‍🔬";
  expect(displayCounts(text, true, "en").chars).toBe(2);
  expect(displayCounts(text, false, "en").chars).toBe([...text].length);
});

it("ignores consumed, composing and modal keystrokes while preserving the original binding", () => {
  const run = vi.fn();
  const handler = createKeydownHandler([
    { id: "export", keys: "Mod-e", label: "Export", run },
  ], false);
  const event = {
    key: "e",
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: null,
    preventDefault: vi.fn(),
  };
  handler({ ...event, isComposing: true });
  handler({ ...event, defaultPrevented: true });
  vi.stubGlobal("document", { querySelector: () => ({}) });
  try {
    handler(event);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(run).not.toHaveBeenCalled();
  expect(event.preventDefault).not.toHaveBeenCalled();
  handler(event);
  expect(run).toHaveBeenCalledTimes(1);
});

it("starts from the mapped active file or falls back to a curated example", () => {
  const map = {
    entries: [
      {
        filePath: "/two.typ",
        start: { line: 2, column: 0 },
        end: { line: 2, column: 5 },
        page: 3,
        rect: { x: 1, y: 1, width: 1, height: 1 },
      },
    ],
    pages: [],
  };
  expect(mappedLesson(map, "/two.typ", 2, "= Results")).toMatchObject({
    first: "Results",
    page: 4,
  });
  expect(mappedLesson(map, "/two.typ", 2, "$ 2^2 $")).toMatchObject({
    kind: "Equation",
    page: 4,
  });
  expect(mappedLesson(map, "/two.typ", 2, "#table(columns:2)")).toMatchObject({
    kind: "Table",
  });
  expect(mappedLesson(map, "/two.typ", 2, "See @section.")).toMatchObject({
    kind: "Reference",
  });
  expect(mappedLesson(map, "/one.typ", 2, "= Results")).toEqual(
    examples.Heading,
  );
  expect(mappedLesson(undefined, "/two.typ", 2, "= Results")).toEqual(
    examples.Heading,
  );
});

it("respects explicit text language and does not infer a mixed manuscript's language", () => {
  const arabic = { text: '#set text(lang: "ar")' };
  const hebrew = { text: '#set text(size: 12pt, lang: "he", weight: 500)' };
  expect(readerLanguage([arabic])).toBe("ar");
  expect(readerLanguage([hebrew])).toBe("he");
  expect(readerLanguage([arabic, hebrew])).toBeUndefined();
  expect(readerLanguage([{ text: "עברית 2026" }])).toBeUndefined();
  expect(
    readerLanguage([{ text: "#set text(lang: selectedLanguage)" }]),
  ).toBeUndefined();
});

it("treats text fields as literals and validates reference and equation values", () => {
  expect(
    lessonSource({ ...examples.Heading, first: "#set page(width: 2cm)" }),
  ).toBe('= #text("#set page(width: 2cm)")');
  expect(
    lessonSource({ ...examples.Reference, second: "bad label" }),
  ).toBeNull();
  expect(lessonSource({ ...examples.Equation, first: "x)" })).toBeNull();
});
