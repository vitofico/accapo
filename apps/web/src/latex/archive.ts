import { zipSync, strToU8 } from "fflate";
import type { Prepared } from "./export.js";

export type LoadAsset = (hash: string) => Promise<Uint8Array | undefined>;

export async function archiveLatex(
  { tex, assets, bibs, warnings }: Prepared,
  load: LoadAsset,
) {
  const files: Record<string, Uint8Array> = {};
  let size = 0;
  function add(name: string, bytes: Uint8Array) {
    size += bytes.length;
    if (size > 64 * 1024 * 1024)
      throw new Error(
        "LaTeX export exceeds 64 MiB. Reduce the size of the included files.",
      );
    files[name] = bytes;
  }
  add("main.tex", strToU8(tex));
  if (warnings.length) add("review.txt", strToU8(warnings.join("\n")));
  bibs.forEach((text, i) => add(`references${i + 1}.bib`, strToU8(text)));
  for (const asset of assets) {
    const bytes = await load(asset.hash);
    if (!bytes)
      throw new Error("Image unavailable on this device: " + asset.path);
    add(asset.name, bytes);
  }
  return zipSync(files, { level: 0 });
}
