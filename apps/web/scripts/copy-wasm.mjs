// Stage the typst runtime assets into public/ so they are served + bundled
// locally (never fetched from a CDN at runtime). Runs before dev/build.
//
//   - the two WASM modules are COPIED from node_modules (offline, always).
//   - the default text fonts are DOWNLOADED once into public/fonts/. typst.ts
//     0.7 bundles NO fonts in the WASM; without them the compiler lays text out
//     with empty glyphs and the preview renders blank. typst.ts's own default is
//     a CDN fetch, which offline-first forbids — so we stage them at build time
//     (network is available at build, like `pnpm install`) and serve them from
//     /fonts/. Pinned to the typst-assets version matching typst.ts 0.7 (Typst
//     0.13). Both public/*.wasm and public/fonts/ are gitignored + regenerated.
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import {
  copyFileSync,
  readFileSync, writeFileSync,
  mkdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stageAssets } from "./font-staging.mjs";

const require = createRequire(import.meta.url);
const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
mkdirSync(publicDir, { recursive: true });

function copy(pkg, file) {
  const dir = dirname(require.resolve(pkg));
  copyFileSync(join(dir, file), join(publicDir, file));
  writeFileSync(join(publicDir, file + ".gz"), gzipSync(readFileSync(join(dir, file)), { level: 6 }));
}

copy("@myriaddreamin/typst-ts-web-compiler", "typst_ts_web_compiler_bg.wasm");
copy("@myriaddreamin/typst-ts-renderer", "typst_ts_renderer_bg.wasm");
console.log("copied typst WASM assets to apps/web/public/");

try {
  await stageAssets(publicDir);
} catch (error) {
  console.error("Could not stage compiler assets. Check network access for the first download and retry pnpm --filter @galley/web copy-wasm.");
  throw error;
}
