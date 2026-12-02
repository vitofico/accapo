import type { SeedFile } from "@galley/collab";
import type { ImportedBinary } from "../binary-files.js";
import { compilerAssetUrls } from "../compiler-assets.js";
import { JOURNAL_FORMAT_PATH, journalFormatSource } from "./journal-format.js";
import main from "./journal-layouts/main.typ?raw";
import styles from "./journal-layouts/styles.typ?raw";
import references from "./journal-layouts/references.bib?raw";
import results from "./journal-layouts/results.json?raw";
import simulation from "./journal-layouts/simulate.py?raw";
import samples from "./journal-layouts/temperature.csv?raw";
import figure from "./journal-layouts/temperature.svg?raw";
import interLicense from "./journal-layouts/Inter-OFL.txt?raw";

export const JOURNAL_DEMO_ID = "journal-layouts";
export const JOURNAL_DEMO_MAIN = "/main.typ";
export const JOURNAL_DEMO_FILES: SeedFile[] = [
  { path: JOURNAL_DEMO_MAIN, text: main },
  { path: JOURNAL_FORMAT_PATH, text: journalFormatSource("ieee-access") },
  { path: "/styles.typ", text: styles },
  { path: "/references.bib", text: references },
  { path: "/results.json", text: results },
  { path: "/simulate.py", text: simulation },
  { path: "/temperature.csv", text: samples },
  { path: "/temperature.svg", text: figure },
  { path: "/fonts/Inter-OFL.txt", text: interLicense },
];

/** Reuse the staged same-origin faces only in this project. */
export function loadJournalDemoFonts(): Promise<ImportedBinary[]> {
  const { fontAssetPrefix } = compilerAssetUrls(import.meta.env.BASE_URL);
  return Promise.all(
    ["Inter_400Regular.ttf", "Inter_700Bold.ttf"].map(async (name) => {
      const response = await fetch(fontAssetPrefix + name);
      if (!response.ok) throw new Error("The demo fonts could not be loaded.");
      return {
        path: "/fonts/" + name,
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    }),
  );
}
