import { TypstEngine } from "@galley/compiler";
import type { ProjectSnapshot } from "@galley/collab";
import { rehearse } from "./recovery-rehearsal.js";

self.onmessage = async ({
  data,
}: MessageEvent<{
  tar: File;
  view: ProjectSnapshot;
  live: string | null;
  assets: { wasmUrl: string; rendererUrl: string; fontAssetPrefix: string };
}>) => {
  try {
    const { assets } = data;
    const load = async (url: string) => {
      const response = await fetch(url, {
        mode: "same-origin",
        redirect: "error",
      });
      if (!response.ok) throw new Error("Bundled compiler unavailable.");
      return response.arrayBuffer();
    };
    const report = await rehearse(
      new Uint8Array(await data.tar.arrayBuffer()),
      data.view,
      data.live,
      async (input) => {
        const engine = await TypstEngine.create({
          compilerModule: () => load(assets.wasmUrl),
          rendererModule: () => load(assets.rendererUrl),
          fontAssetPrefix: assets.fontAssetPrefix,
        });
        return engine.render(input);
      },
    );
    self.postMessage({ report });
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error
          ? error.message
          : "Could not inspect this backup.",
    });
  }
};
