import { defineConfig, loadEnv, type Plugin } from "vite";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import react from "@vitejs/plugin-react";
import { buildSocialMetaTags } from "./src/social-meta.js";

function offlineBundle(): Plugin {
  let directory = "";
  const hash = (input:string | Uint8Array) => createHash("sha256").update(input).digest("hex");
  return {
    name: "accapo-local-offline",
    apply: "build",
    configResolved(config) {directory = resolve(config.root,config.build.outDir);},
    closeBundle() {
      const source = readFileSync(new URL("./scripts/offline-worker.js",import.meta.url),"utf8");
      const entries = readdirSync(directory,{recursive:true,withFileTypes:true})
        .filter(f=>f.isFile())
        .map(f=>resolve(f.parentPath,f.name).slice(directory.length+1).replaceAll("\\","/"))
        .filter(path=>/^(?:index\.html|notices\.html|font-inventory\.json|assets\/|fonts\/|notices\/|attribution|[^/]+\.(?:png|ico|webp|svg|wasm|webmanifest)$)/i.test(path) && !/\.(?:gz|br|map)$/.test(path))
        .sort()
        .map(path=>[path,hash(readFileSync(resolve(directory,path)))]);
      const assets = JSON.stringify(entries);
      writeFileSync(resolve(directory,"offline-worker.js"),
        `const version="${hash(source+assets)}", assets=${assets};\n${source}`);
    },
  };
}

/**
 * Write a gzip copy beside each text and font file. The web server sends it to
 * every browser that accepts gzip; nothing in front of it compresses.
 */
function compressedCopies(): Plugin {
  let directory = "";
  return {
    name: "accapo-compressed-copies",
    apply: "build",
    configResolved(config) {directory = resolve(config.root,config.build.outDir);},
    closeBundle() {
      for (const file of readdirSync(directory,{recursive:true,withFileTypes:true})) {
        // The server rewrites index.html per deployment, so it is sent as it is.
        if (!file.isFile() || file.name==="index.html" || !/\.(?:js|css|html|svg|json|ttf|otf)$/.test(file.name)) continue;
        const path = resolve(file.parentPath,file.name);
        writeFileSync(path+".gz",gzipSync(readFileSync(path),{level:9}));
      }
    },
  };
}

/**
 * Inject Open Graph / Twitter Card tags into index.html at build time.
 *
 * They must carry ABSOLUTE urls (crawlers do not reliably resolve relative
 * ones), and the only origin that is right for a deployment is its own — so the
 * origin comes from `VITE_GALLEY_PUBLIC_URL` rather than being hardcoded. With
 * the variable unset this plugin is the IDENTITY: `buildSocialMetaTags` returns
 * "" and the HTML passes through untouched, so every self-hosted build is
 * byte-identical to before. Only the Demo workflow sets it.
 */
function socialMeta(publicUrl: string | undefined): Plugin {
  return {
    name: "galley-social-meta",
    transformIndexHtml: {
      order: "pre",
      handler(html: string): string {
        const tags = buildSocialMetaTags(publicUrl);
        if (tags === "") return html;
        return html.replace("</head>", `  ${tags}\n  </head>`);
      },
    },
  };
}

// The typst compiler runs in a Web Worker (ES module). WASM is served from
// public/ (copied there by scripts/copy-wasm.mjs) so nothing is fetched from a
// CDN at runtime. The two typst WASM packages are excluded from dep
// pre-bundling — they are large and loaded as raw bytes by the worker.
export default defineConfig(({ mode }) => {
  // loadEnv (not bare process.env) so a self-hoster's .env file works the same
  // way it does for every other VITE_ variable the app reads.
  const env = loadEnv(mode, process.cwd(), "");
  return {
  plugins: [react(), socialMeta(env["VITE_GALLEY_PUBLIC_URL"]), offlineBundle(), compressedCopies()],
  worker: { format: "es" },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  // Yjs (and the protocols built on it) MUST be singletons — two copies break
  // `instanceof` checks across @galley/collab, y-codemirror.next, and the app.
  resolve: { dedupe: ["yjs", "y-protocols", "lib0"] },
  optimizeDeps: {
    exclude: ["@myriaddreamin/typst-ts-web-compiler", "@myriaddreamin/typst-ts-renderer"],
  },
  // Keep the CRDT core shared. The y-codemirror.next binding belongs with
  // the editor, otherwise every Yjs consumer also loads CodeMirror. Leave
  // other dependencies to Rollup so lazy features stay off the startup path.
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](yjs|y-protocols|y-indexeddb|lib0)[\\/]/.test(id)) {
            return "yjs";
          }
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
          if (/[\\/]node_modules[\\/](@codemirror|@lezer|codemirror|y-codemirror\.next)[\\/]/.test(id)) return "codemirror";
          return undefined;
        },
      },
    },
  },
  };
});
